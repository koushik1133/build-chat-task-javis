import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emitEvent } from "@/lib/events/bus";
import { issueShareToken } from "@/lib/share-tokens";
import { businessName } from "./quotes";
import { emailDate, emailGreeting, emailMoney, recipientI18n } from "./email-locale";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { getBillingSettings, DEFAULT_DUNNING_SCHEDULE } from "./settings";
import { creditedSql, hasRefundSql, outstandingSql } from "./credits";

/**
 * Payment terms follow-up ("dunning").
 *
 * - `markOverdue(limit)`: sent / partially paid invoices past `due_at` → `overdue` (+ `invoice.overdue`).
 * - `sendReminders(limit)`: one transactional email per step of the org's
 *   `dunning_schedule` (days relative to due; negative = before due). The
 *   contact-level `invoice_reminders_opt_out` flag suppresses reminders; the
 *   marketing-consent gate does not apply because these are transactional.
 *
 * Both are bounded sweeps, idempotent and safe to call from every cron tick.
 *
 * An invoice behind an online shop order still waiting for payment is skipped by both (the shop's own hold window
 * decides when that order is given up on).
 *
 * An invoice that had money handed back (a refund on any of its payments) is never marked late and never reminded:
 * the customer was just paid back, so a reminder would ask for the money again. A business that still wants it
 * sends a reminder or a pay link by hand; a credit note settles the invoice and ends the question.
 */

export const DAY_MS = 86_400_000;

/**
 * SQL: true when the invoice behind `alias` belongs to an online shop order that is still waiting for payment.
 * The shopper is inside the shop's hold window (see storefront/abandoned-orders), so a "payment overdue" mark or
 * reminder would chase someone who is just about to pay; if they never do, the order is cancelled and the invoice
 * voided, so they are never owed one. Event and till orders carry a sales channel and are not matched.
 */
export function unpaidOnlineOrderSql(alias = "invoices"): string {
  return `EXISTS (SELECT 1 FROM orders uo WHERE uo.user_id = ${alias}.user_id AND uo.invoice_id = ${alias}.id AND uo.status = 'pending_payment' AND uo.channel IS NULL)`;
}

/**
 * Pure: which reminder step (1-based) is due right now. Returns 0 when none,
 * or `reminderCount` when the next step has not been reached yet, so the
 * caller sends exactly when `dueStep > reminderCount`.
 */
export function dueReminderStep(dueAt: Date, now: Date, schedule: readonly number[] = DEFAULT_DUNNING_SCHEDULE): number {
  const sorted = [...schedule].sort((a, b) => a - b);
  let step = 0;
  for (const offset of sorted) {
    if (now.getTime() >= dueAt.getTime() + offset * DAY_MS) step++;
    else break;
  }
  return step;
}

/** Pure: the date of the next reminder after `reminderCount` sends, or null when the schedule is exhausted. */
export function nextReminderAt(dueAt: Date, reminderCount: number, schedule: readonly number[] = DEFAULT_DUNNING_SCHEDULE): Date | null {
  const sorted = [...schedule].sort((a, b) => a - b);
  const offset = sorted[reminderCount];
  return offset === undefined ? null : new Date(dueAt.getTime() + offset * DAY_MS);
}

export interface OverdueResult {
  scanned: number;
  marked: number;
}

export async function markOverdue(limit = 200): Promise<OverdueResult> {
  const cap = Math.min(Math.max(Math.floor(limit), 1), 1000);
  await settleCredited(cap);
  const due = await query<{ id: string; user_id: string; number: string; due_at: string; outstanding: string; currency: string }>(
    `SELECT i.id, i.user_id, i.number, i.due_at, ${outstandingSql("i")} AS outstanding, i.currency FROM invoices i
      WHERE i.status IN ('sent', 'partially_paid') AND i.due_at IS NOT NULL AND i.due_at < NOW() AND ${outstandingSql("i")} > 0
        AND NOT ${hasRefundSql("i")} AND NOT ${unpaidOnlineOrderSql("i")}
      ORDER BY i.due_at ASC LIMIT $1`,
    [cap]
  );
  const out: OverdueResult = { scanned: due.length, marked: 0 };
  for (const row of due) {
    const flipped = await query<{ id: string }>(
      `UPDATE invoices SET status = 'overdue', updated_at = NOW() WHERE id = $1 AND status IN ('sent', 'partially_paid') RETURNING id`,
      [row.id]
    );
    if (flipped.length === 0) continue;
    out.marked++;
    await emitEvent(row.user_id, {
      type: "invoice.overdue",
      entity: "invoice",
      entityId: row.id,
      data: { number: row.number, due_at: row.due_at, outstanding_minor: Number(row.outstanding), currency: row.currency },
    });
  }
  return out;
}

/** Invoices that payments and credit notes cover between them but that were never settled (an interrupted issue, or a note from before credits counted). */
async function settleCredited(limit: number): Promise<void> {
  const rows = await query<{ id: string; user_id: string }>(
    `SELECT DISTINCT i.id, i.user_id FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id AND i.user_id = n.user_id
      WHERE n.status <> 'draft' AND i.status IN ('sent', 'partially_paid', 'overdue') AND i.total_minor > 0 AND i.total_minor - COALESCE(i.paid_minor, 0) - ${creditedSql("i")} <= 0 LIMIT $1`,
    [limit]
  );
  if (rows.length === 0) return;
  const [{ recomputeInvoiceStatus }, { reconcilePlan }] = await Promise.all([import("./invoices"), import("@/lib/payment-plans/plans")]);
  for (const r of rows) {
    await recomputeInvoiceStatus(r.id)
      .then(() => reconcilePlan(r.user_id, r.id))
      .catch((err: unknown) => console.error(`[dunning] settling credited invoice ${r.id} failed:`, err instanceof Error ? err.message : err));
  }
}

export interface ReminderResult {
  scanned: number;
  sent: number;
  skipped_opt_out: number;
}

interface Candidate {
  id: string;
  user_id: string;
  number: string;
  due_at: string;
  outstanding: string;
  currency: string;
  reminder_count: number | string | null;
  contact_id?: string | null;
  contact_email: string | null;
  contact_name: string | null;
  opt_out: boolean | null;
}

export async function sendReminders(limit = 100, now = new Date()): Promise<ReminderResult> {
  const cap = Math.min(Math.max(Math.floor(limit), 1), 500);
  const out: ReminderResult = { scanned: 0, sent: 0, skipped_opt_out: 0 };
  const hasOptOut = await tableExists("crm_contacts");
  const rows = await query<Candidate>(
    `SELECT i.id, i.user_id, i.number, i.due_at, ${outstandingSql("i")} AS outstanding, i.currency, i.reminder_count, i.contact_id,
            c.email AS contact_email, c.full_name AS contact_name${hasOptOut ? ", c.invoice_reminders_opt_out AS opt_out" : ", NULL::boolean AS opt_out"}
       FROM invoices i LEFT JOIN crm_contacts c ON c.id = i.contact_id
      WHERE i.status IN ('sent', 'partially_paid', 'overdue') AND i.due_at IS NOT NULL
        AND ${outstandingSql("i")} > 0 AND i.due_at < $2 AND (i.last_reminder_at IS NULL OR i.last_reminder_at < $3)
        AND NOT ${hasRefundSql("i")} AND NOT ${unpaidOnlineOrderSql("i")}
      ORDER BY i.due_at ASC LIMIT $1`,
    // Widest pre-due window the schedule allows is 60 days; never remind twice within 20h.
    [cap, new Date(now.getTime() + 60 * DAY_MS).toISOString(), new Date(now.getTime() - 20 * 3_600_000).toISOString()]
  ).catch((err: unknown) => {
    // Pre-migration (reminder_count / last_reminder_at / opt-out columns missing) or a DB error:
    // nothing to remind, but never silently — the cron log must show why zero reminders went out.
    console.error("[dunning] reminder candidate query failed:", err instanceof Error ? err.message : err);
    return [] as Candidate[];
  });
  out.scanned = rows.length;

  const settingsCache = new Map<string, Awaited<ReturnType<typeof getBillingSettings>>>();
  const nameCache = new Map<string, string>();
  for (const r of rows) {
    const to = r.contact_email?.trim();
    if (!to) continue;
    if (r.opt_out) {
      out.skipped_opt_out++;
      continue;
    }
    let settings = settingsCache.get(r.user_id);
    if (!settings) {
      settings = await getBillingSettings(r.user_id);
      settingsCache.set(r.user_id, settings);
    }
    const count = Number(r.reminder_count ?? 0);
    const step = dueReminderStep(new Date(r.due_at), now, settings.dunning_schedule);
    if (step <= count) continue;

    // Claim the step first so two workers never send the same reminder.
    const claimed = await query<{ id: string }>(
      `UPDATE invoices SET reminder_count = $2, last_reminder_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND COALESCE(reminder_count, 0) = $3 RETURNING id`,
      [r.id, step, count]
    );
    if (claimed.length === 0) continue;

    let from = nameCache.get(r.user_id);
    if (!from) {
      from = await businessName(r.user_id);
      nameCache.set(r.user_id, from);
    }
    const outstanding = Number(r.outstanding);
    const link = await issueShareToken(r.user_id, "invoice", r.id, 60, { recipient: to });
    const dueDate = new Date(r.due_at);
    const late = now.getTime() > dueDate.getTime();
    const days = Math.round(Math.abs(now.getTime() - dueDate.getTime()) / DAY_MS);
    const i18n = await recipientI18n(r.user_id, r.contact_id ? { contactId: r.contact_id } : { email: to });
    const when = late
      ? days === 0
        ? emailText("email.paymentReminder.dueToday", i18n.locale)
        : i18n.tn("email.paymentReminder.dueAgo", days)
      : i18n.tn("email.paymentReminder.dueIn", days);
    const mail = renderEmail("paymentReminder", i18n.locale, {
      greeting: emailGreeting(i18n.locale, r.contact_name),
      number: r.number,
      amount: emailMoney(i18n, outstanding, r.currency),
      when,
      date: emailDate(i18n, dueDate),
      url: link.url,
      from,
    });
    const subject = late && days > 0 ? emailText("email.paymentReminder.subjectOverdue", i18n.locale, { number: r.number, from }) : mail.subject;
    await enqueueNotification(r.user_id, {
      channel: "email",
      recipient: to,
      subject,
      body: mail.body,
      data: { kind: "invoice_reminder", invoice_id: r.id, number: r.number, step, url: link.url, locale: i18n.locale },
    });
    out.sent++;
    await emitEvent(r.user_id, {
      type: "invoice.reminder_sent",
      entity: "invoice",
      entityId: r.id,
      data: { number: r.number, step, to, outstanding_minor: outstanding, currency: r.currency, due_at: r.due_at },
    });
  }
  return out;
}

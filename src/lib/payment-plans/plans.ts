import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { logger } from "@/lib/log/logger";
import { creditedSql, outstandingOf } from "@/lib/money/credits";
import { PaymentBeingCheckedError, createPayLink, getInvoice, recordPayment } from "@/lib/money/invoices";
import { emailDate, emailMoney } from "@/lib/money/email-locale";
import { businessName } from "@/lib/money/quotes";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { simulatedPaymentsAllowed } from "@/lib/payments";
import { chargeSavedOnce, unsettledCharge } from "@/lib/payments/charges";
import { PaymentProviderError, PaymentsNotSetUpError } from "@/lib/payments/errors";
import { providerForAccount } from "@/lib/payments/resolve";
import type { SavedMethod } from "@/lib/payments/setups";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { issueShareToken } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { chargeableMethod, consentBundle, removeMethod, savePlanMethod, type ConsentEvidenceInput } from "./cards";
import { PayFlexError, isUniqueViolation } from "./errors";
import { sendPlanFailed, sendPlanInvite, sendPlanPaid, sendPlanReminder } from "./notify";
import { DAY_MS, INTERVAL_UNITS, PLAN_OPEN_STATUSES, PLAN_REMINDER_DAYS, coveredCount, dueDates, instalmentCharge, instalmentsDue, nextRetryAt, reachedCount, splitAmount, type InstalmentStatus, type IntervalUnit, type PlanStatus } from "./pure";

/**
 * Payment plans: an invoice paid in instalments.
 *
 * The invoice stays the only money record, so the ledger, statements and the pay link keep working: every instalment
 * is an ordinary invoice payment, and `reconcilePlan` (called after any payment on the invoice) ticks off whatever
 * the paid total covers, however the customer paid it.
 *
 * One plan is worked on by one worker at a time (`lock_until`, a conditional UPDATE). A charge uses the instalment id
 * and its attempt number as idempotency key; the attempt only moves on after a definite decline, so a crash and a
 * re-run can never charge twice.
 */

const LOCK_MS = 10 * 60_000;

export interface InstalmentDTO { id: string; seq: number; due_at: string; amount_minor: number; /** Still to pay of it: payments and credits on the invoice are off. */ due_minor: number; currency: string; status: InstalmentStatus; attempts: number; error: string | null; paid_at: string | null }
export interface PlanDTO {
  id: string;
  invoice_id: string;
  invoice_number: string;
  invoice_status: string;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  status: PlanStatus;
  total_minor: number;
  paid_minor: number;
  remaining_minor: number;
  currency: string;
  instalment_count: number;
  interval_unit: IntervalUnit;
  autopay: boolean;
  consent_text: string | null;
  consent_at: string | null;
  next_action_at: string | null;
  created_at: string;
  completed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  instalments: InstalmentDTO[];
}
interface PlanRow {
  id: string; user_id: string; invoice_id: string; contact_id: string | null; status: PlanStatus; total_minor: string | number; currency: string; base_paid_minor: string | number; instalment_count: number; interval_unit: IntervalUnit;
  method_id: string | null; autopay: boolean; consent_text: string | null; consent_at: string | Date | null; next_action_at: string | Date | null; lock_until: string | Date | null; lock_ref: string | null; payoff_attempt: number;
  completed_at: string | Date | null; cancelled_at: string | Date | null; cancel_reason: string | null; created_at: string | Date;
  invoice_number: string; invoice_status: string; invoice_total: string | number; invoice_paid: string | number; invoice_credited: string | number; contact_name: string | null; contact_email: string | null;
}
interface ItemRow { id: string; seq: number; due_at: string | Date; amount_minor: string | number; currency: string; status: InstalmentStatus; attempts: number; charge_minor: string | number | null; error: string | null; paid_at: string | Date | null; reminded_at: string | Date | null }

const SEL = `SELECT p.id, p.user_id, p.invoice_id, p.contact_id, p.status, p.total_minor, p.currency, p.base_paid_minor, p.instalment_count, p.interval_unit, p.method_id, p.autopay, p.consent_text, p.consent_at, p.next_action_at,
  p.lock_until, p.lock_ref, p.payoff_attempt, p.completed_at, p.cancelled_at, p.cancel_reason, p.created_at,
  i.number AS invoice_number, i.status AS invoice_status, i.total_minor AS invoice_total, i.paid_minor AS invoice_paid, ${creditedSql("i")} AS invoice_credited, c.full_name AS contact_name, c.email AS contact_email
  FROM payment_plans p JOIN invoices i ON i.id = p.invoice_id AND i.user_id = p.user_id LEFT JOIN crm_contacts c ON c.id = p.contact_id AND c.user_id = p.user_id`;
const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);

async function planRow(id: string, dataId?: string): Promise<PlanRow | null> {
  return dataId ? queryOne<PlanRow>(`${SEL} WHERE p.id = $1 AND p.user_id = $2`, [id, dataId]) : queryOne<PlanRow>(`${SEL} WHERE p.id = $1`, [id]);
}
async function itemRows(planId: string): Promise<ItemRow[]> {
  return query<ItemRow>(`SELECT id, seq, due_at, amount_minor, currency, status, attempts, charge_minor, error, paid_at, reminded_at FROM payment_plan_instalments WHERE plan_id = $1 ORDER BY seq ASC LIMIT 60`, [planId]);
}
const invoiceLeft = (p: PlanRow): number => outstandingOf({ status: p.invoice_status, total_minor: Number(p.invoice_total), paid_minor: Number(p.invoice_paid), credited_minor: Number(p.invoice_credited) });
const openItem = (i: Pick<ItemRow, "status">): boolean => i.status === "scheduled" || i.status === "failed" || i.status === "processing";

function toDTO(p: PlanRow, items: ItemRow[]): PlanDTO {
  const total = Number(p.total_minor);
  const paid = Math.min(total, Math.max(0, Number(p.invoice_paid) - Number(p.base_paid_minor)));
  const due = instalmentsDue(items.map((i) => Number(i.amount_minor)), Number(p.invoice_paid) - Number(p.base_paid_minor), invoiceLeft(p));
  return {
    id: p.id, invoice_id: p.invoice_id, invoice_number: p.invoice_number, invoice_status: p.invoice_status, contact_id: p.contact_id, contact_name: p.contact_name, contact_email: p.contact_email, status: p.status,
    total_minor: total, paid_minor: paid, remaining_minor: Math.max(0, Math.min(total - paid, invoiceLeft(p))), currency: p.currency, instalment_count: Number(p.instalment_count), interval_unit: p.interval_unit,
    autopay: Boolean(p.autopay) && Boolean(p.method_id), consent_text: p.consent_text, consent_at: iso(p.consent_at), next_action_at: iso(p.next_action_at), created_at: new Date(p.created_at).toISOString(), completed_at: iso(p.completed_at),
    cancelled_at: iso(p.cancelled_at), cancel_reason: p.cancel_reason,
    instalments: items.map((r, n) => ({ id: r.id, seq: Number(r.seq), due_at: new Date(r.due_at).toISOString(), amount_minor: Number(r.amount_minor), due_minor: openItem(r) ? due[n] : 0, currency: r.currency, status: r.status, attempts: Number(r.attempts), error: r.error, paid_at: iso(r.paid_at) })),
  };
}

export async function getPlan(dataId: string, id: string): Promise<PlanDTO | null> {
  const p = await planRow(id, dataId);
  return p ? toDTO(p, await itemRows(p.id)) : null;
}
export async function listPlans(dataId: string, opts: { status?: string | null; contactId?: string | null; invoiceId?: string | null; cursor?: Cursor | null; limit?: number } = {}): Promise<PlanDTO[]> {
  const params: unknown[] = [dataId];
  let where = "p.user_id = $1";
  const eq = (col: string, v: string | null | undefined) => {
    if (!v) return;
    params.push(v);
    where += ` AND p.${col} = $${params.length}`;
  };
  eq("status", opts.status);
  eq("contact_id", opts.contactId);
  eq("invoice_id", opts.invoiceId);
  where += keysetClause(opts.cursor, params, { alias: "p." });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  const plans = await query<PlanRow>(`${SEL} WHERE ${where} ORDER BY ${keysetOrder("p.")} LIMIT $${params.length}`, params);
  if (plans.length === 0) return [];
  const items = await query<ItemRow & { plan_id: string }>(
    `SELECT plan_id, id, seq, due_at, amount_minor, currency, status, attempts, charge_minor, error, paid_at, reminded_at FROM payment_plan_instalments WHERE user_id = $1 AND plan_id = ANY($2::text[]) ORDER BY seq ASC`,
    [dataId, plans.map((p) => p.id)]
  );
  return plans.map((p) => toDTO(p, items.filter((i) => i.plan_id === p.id)));
}

/* ── create ──────────────────────────────────────────────────────────── */

export const PlanInputSchema = z
  .object({
    invoice_id: z.string().min(1).max(100),
    count: z.number().int().min(2).max(36),
    interval: z.enum(INTERVAL_UNITS),
    /** First due date; leave out to take the first payment when the customer agrees. */
    first_due_at: Timestamp.optional(),
    /** First payment, when it differs from the others. */
    first_minor: z.number().int().min(1).max(1_000_000_000_000).optional(),
    notify: z.boolean().default(true),
  })
  .strict();
export type PlanInput = z.infer<typeof PlanInputSchema>;

export function planAmounts(outstanding: number, count: number, firstMinor?: number): number[] {
  if (firstMinor === undefined) return splitAmount(outstanding, count);
  if (firstMinor >= outstanding) throw new PayFlexError("invalid_amount", "The first payment must leave something to pay");
  return [firstMinor, ...splitAmount(outstanding - firstMinor, count - 1)];
}

export async function createPlan(dataId: string, input: PlanInput, actor: string | null, now: Date = new Date()): Promise<{ plan: PlanDTO; url: string; path: string }> {
  let inv = await getInvoice(dataId, input.invoice_id);
  if (!inv) throw new PayFlexError("not_found", "Invoice not found", 404);
  if (inv.status === "void" || inv.status === "paid") throw new PayFlexError("invoice_closed", `This invoice is ${inv.status}`, 409);
  // A deposit the customer already paid comes off first, so the plan only covers what is left.
  const { applyDepositsToInvoice } = await import("./deposits");
  if ((await applyDepositsToInvoice(dataId, inv.id)) > 0) inv = (await getInvoice(dataId, inv.id)) ?? inv;
  const outstanding = inv.outstanding_minor;
  if (outstanding <= 0) throw new PayFlexError("nothing_due", "Nothing is outstanding on this invoice", 409);
  let amounts: number[];
  try {
    amounts = planAmounts(outstanding, input.count, input.first_minor);
  } catch (err) {
    if (err instanceof PayFlexError) throw err;
    throw new PayFlexError("invalid_count", "That is too many payments for this amount");
  }
  const first = input.first_due_at ? new Date(input.first_due_at) : now;
  if (first.getTime() < now.getTime() - DAY_MS) throw new PayFlexError("invalid_date", "The first payment cannot be in the past");
  if (first.getTime() > now.getTime() + 366 * DAY_MS) throw new PayFlexError("invalid_date", "Start within a year");
  const dates = dueDates(first, input.interval, input.count);
  const id = randomUUID();
  const invoice = inv;
  try {
    await withRetry(() =>
      transaction(async (client) => {
        await client.query(
          `INSERT INTO payment_plans (id, user_id, invoice_id, contact_id, open_key, status, total_minor, currency, base_paid_minor, instalment_count, interval_unit, autopay, payoff_attempt, created_by)
           VALUES ($1,$2,$3,$4,$5,'proposed',$6,$7,$8,$9,$10,FALSE,0,$11)`,
          // One open plan per invoice: the key is freed when the plan ends.
          [id, dataId, invoice.id, invoice.contact_id, `open:${invoice.id}`, outstanding, invoice.currency.toUpperCase(), invoice.paid_minor, input.count, input.interval, actor]
        );
        for (let i = 0; i < amounts.length; i++) {
          await client.query(
            `INSERT INTO payment_plan_instalments (id, user_id, plan_id, seq, due_at, amount_minor, currency, status, attempts) VALUES ($1,$2,$3,$4,$5,$6,$7,'scheduled',0)`,
            [randomUUID(), dataId, id, i + 1, dates[i].toISOString(), amounts[i], invoice.currency.toUpperCase()]
          );
        }
      })
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new PayFlexError("plan_exists", "This invoice already has a payment plan", 409);
    throw err;
  }
  if (invoice.status === "draft") await query(`UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [invoice.id, dataId]);
  const plan = (await getPlan(dataId, id)) as PlanDTO;
  const link = await planLink(dataId, plan);
  await emitEvent(dataId, { type: "payment_plan.created", entity: "payment_plan", entityId: id, data: { invoice_id: invoice.id, contact_id: invoice.contact_id, total_minor: outstanding, currency: plan.currency, instalments: input.count } });
  if (input.notify) await sendPlanInvite(dataId, plan, link.url).catch(() => false);
  return { plan, url: link.url, path: link.path };
}

export async function planLink(dataId: string, plan: Pick<PlanDTO, "id" | "contact_email">): Promise<{ url: string; path: string; token: string }> {
  return issueShareToken(dataId, "payment_plan", plan.id, 400, { recipient: plan.contact_email });
}

/** What the customer agrees to, with the whole schedule spelled out. */
export async function planConsentText(dataId: string, plan: PlanDTO, lang: string | null | undefined): Promise<string> {
  const i18n = consentBundle(lang);
  const org = await businessName(dataId);
  const schedule = plan.instalments.map((i) => `${emailMoney(i18n, i.amount_minor, i.currency)} ${i.seq === 1 && new Date(i.due_at).getTime() <= Date.now() ? "" : `(${emailDate(i18n, i.due_at)})`}`.trim()).join(", ");
  return `${i18n.t("public.instalments.consent", { org, total: emailMoney(i18n, plan.total_minor, plan.currency), count: i18n.fmt.number(plan.instalment_count) })} ${schedule}`;
}

/* ── lock ────────────────────────────────────────────────────────────── */

async function lockPlan(id: string, statuses: readonly PlanStatus[], now: Date): Promise<PlanRow | null> {
  const ref = randomUUID();
  const r = await withRetry(() =>
    queryOne<{ id: string }>(
      `UPDATE payment_plans SET lock_until = $2, lock_ref = $3, updated_at = NOW() WHERE id = $1 AND status = ANY($4::text[]) AND (lock_until IS NULL OR lock_until < $5) RETURNING id`,
      [id, new Date(now.getTime() + LOCK_MS).toISOString(), ref, [...statuses], now.toISOString()]
    )
  );
  return r ? planRow(id) : null;
}
async function unlockPlan(p: Pick<PlanRow, "id" | "lock_ref">): Promise<void> {
  await query(`UPDATE payment_plans SET lock_until = NULL, lock_ref = NULL WHERE id = $1 AND lock_ref = $2`, [p.id, p.lock_ref]);
}
/** Run `fn` while holding the plan. Throws `busy` when someone else holds it. */
async function withPlan<T>(dataId: string, id: string, statuses: readonly PlanStatus[], now: Date, fn: (p: PlanRow) => Promise<T>): Promise<T> {
  const cur = await planRow(id, dataId);
  if (!cur) throw new PayFlexError("not_found", "Payment plan not found", 404);
  if (!statuses.includes(cur.status)) throw new PayFlexError("wrong_state", `This plan is ${cur.status.replace("_", " ")}`, 409);
  const p = await lockPlan(id, statuses, now);
  if (!p) throw new PayFlexError("busy", "A payment is in progress; try again in a moment", 409);
  try {
    return await fn(p);
  } finally {
    await unlockPlan(p);
  }
}

/* ── accept ──────────────────────────────────────────────────────────── */

export interface AcceptInput extends ConsentEvidenceInput {
  autopay: boolean;
  simulate?: "ok" | "decline";
  /** Card saved on the provider's page, with the consent text the customer agreed to before going there. */
  method?: SavedMethod;
  consentText?: string | null;
}
export interface AcceptResult { plan: PlanDTO; pay_url: string | null }

/**
 * The customer agrees. With autopay the method is saved under the stored consent and the first payment due now is
 * charged straight away: if it is declined nothing is agreed and no card stays on file. Without autopay they get the
 * link for the first payment.
 */
export async function acceptPlan(dataId: string, id: string, input: AcceptInput, now: Date = new Date()): Promise<AcceptResult> {
  const plan = await getPlan(dataId, id);
  if (!plan) throw new PayFlexError("not_found", "Payment plan not found", 404);
  const text = input.consentText || (await planConsentText(dataId, plan, input.lang));
  return withPlan(dataId, id, ["proposed"], now, async (p) => {
    const inv = await getInvoice(dataId, p.invoice_id);
    if (!inv || inv.status === "void" || inv.status === "paid") throw new PayFlexError("invoice_closed", "This invoice can no longer be paid in instalments", 409);
    let methodId: string | null = null;
    if (input.autopay) {
      if (!p.contact_id) throw new PayFlexError("no_contact", "This invoice has no customer to save a card for", 409);
      methodId = await savePlanMethod(dataId, { contactId: p.contact_id, currency: p.currency, maxMinor: Number(p.total_minor), consentText: text, evidence: input, simulate: input.simulate, method: input.method });
    }
    await query(`UPDATE payment_plans SET autopay = $2, method_id = $3, consent_text = $4, consent_at = NOW(), consent_ip = $5, consent_ua = $6, updated_at = NOW() WHERE id = $1`, [p.id, input.autopay, methodId, text, input.ip ?? null, input.ua?.slice(0, 500) ?? null]);
    const fresh = (await planRow(p.id)) as PlanRow;
    let payUrl: string | null = null;
    if (input.autopay) {
      const r = await chargeDue(fresh, now, { first: true });
      if (r.outcome === "failed" || r.outcome === "unavailable") {
        if (methodId) await removeMethod(dataId, methodId, "system").catch(() => undefined);
        await query(`UPDATE payment_plans SET autopay = FALSE, method_id = NULL, consent_text = NULL, consent_at = NULL, consent_ip = NULL, consent_ua = NULL WHERE id = $1 AND status = 'proposed'`, [p.id]);
        await query(`UPDATE payment_plan_instalments SET status = 'scheduled', error = NULL, updated_at = NOW() WHERE plan_id = $1 AND status = 'failed'`, [p.id]);
        throw new PayFlexError(r.outcome === "failed" ? "card_declined" : "provider_unavailable", r.outcome === "failed" ? "The card was declined" : "Payment is not available right now", r.outcome === "failed" ? 402 : 501);
      }
    }
    await activate(dataId, fresh, now);
    await reconcilePlan(dataId, p.invoice_id);
    if (!input.autopay) payUrl = await nextPayUrl(dataId, p.id);
    await emitEvent(dataId, { type: "payment_plan.accepted", entity: "payment_plan", entityId: p.id, data: { invoice_id: p.invoice_id, contact_id: p.contact_id, autopay: input.autopay } });
    return { plan: (await getPlan(dataId, p.id)) as PlanDTO, pay_url: payUrl };
  });
}

async function activate(dataId: string, p: PlanRow, now: Date): Promise<void> {
  await query(`UPDATE payment_plans SET status = 'active', updated_at = NOW() WHERE id = $1 AND status = 'proposed'`, [p.id]);
  await parkInvoice(p);
  await schedule(p.id, now);
}

/** The plan owns follow-ups: the invoice is due with its last payment and ordinary reminders are parked. */
async function parkInvoice(p: PlanRow): Promise<void> {
  const items = await itemRows(p.id);
  const last = items[items.length - 1];
  if (!last) return;
  await query(
    `UPDATE invoices SET due_at = $3, reminder_count = 99, status = CASE WHEN status = 'overdue' THEN CASE WHEN paid_minor > 0 THEN 'partially_paid' ELSE 'sent' END ELSE status END, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status NOT IN ('paid', 'void')`,
    [p.invoice_id, p.user_id, new Date(last.due_at).toISOString()]
  );
}

/** When the sweep should look at this plan next: the earliest unpaid due date (or its reminder). */
async function schedule(planId: string, now: Date): Promise<void> {
  const items = await itemRows(planId);
  const open = items.filter((i) => i.status === "scheduled" || i.status === "failed" || i.status === "processing");
  const next = open[0];
  if (!next) {
    await query(`UPDATE payment_plans SET next_action_at = NULL WHERE id = $1`, [planId]);
    return;
  }
  const due = new Date(next.due_at);
  let at: Date | null;
  if (next.status === "failed") at = nextRetryAt(due, Number(next.attempts), now);
  else if (next.status === "processing") at = new Date(now.getTime() + LOCK_MS);
  else at = !next.reminded_at && due.getTime() - PLAN_REMINDER_DAYS * DAY_MS > now.getTime() ? new Date(due.getTime() - PLAN_REMINDER_DAYS * DAY_MS) : due.getTime() > now.getTime() ? due : new Date(now.getTime() + 12 * 3_600_000);
  await query(`UPDATE payment_plans SET next_action_at = $2 WHERE id = $1`, [planId, at ? at.toISOString() : null]);
}

/* ── charging ────────────────────────────────────────────────────────── */

type Outcome = { outcome: "paid" | "nothing_due" | "failed" | "unknown" | "unavailable" | "no_method"; amount: number; error?: string };

/** Charge the earliest unpaid instalment that is due. The caller holds the plan lock. */
async function chargeDue(p: PlanRow, now: Date, opts: { first?: boolean } = {}): Promise<Outcome> {
  const inv = await getInvoice(p.user_id, p.invoice_id);
  if (!inv || inv.status === "void" || inv.status === "paid") return { outcome: "nothing_due", amount: 0 };
  const items = await itemRows(p.id);
  const item = items.find((i) => i.status === "scheduled" || i.status === "failed" || i.status === "processing");
  if (!item || new Date(item.due_at).getTime() > now.getTime()) return { outcome: "nothing_due", amount: 0 };
  const amounts = items.map((i) => Number(i.amount_minor));
  const paid = inv.paid_minor - Number(p.base_paid_minor);
  // A re-run of an interrupted charge repeats exactly the same amount under the same key.
  const amount = item.status === "processing" && item.charge_minor !== null ? Number(item.charge_minor) : instalmentCharge(amounts, Number(item.seq), paid, inv.outstanding_minor);
  if (amount <= 0) {
    await reconcilePlan(p.user_id, p.invoice_id);
    return { outcome: "nothing_due", amount: 0 };
  }
  const method = await chargeableMethod(p.user_id, p.method_id);
  if (!method) return { outcome: "no_method", amount };
  try {
    const { provider, mode } = await providerForAccount(p.user_id, method.accountId, method.provider);
    if ((mode === "simulated" && !simulatedPaymentsAllowed()) || !provider.configured()) return { outcome: "unavailable", amount };
  } catch (err) {
    // The account is disconnected: the plan carries on with pay links. An interrupted charge keeps waiting for its answer.
    if (err instanceof PaymentProviderError) return { outcome: item.status === "processing" && (await unsettledCharge(p.user_id, p.invoice_id)) ? "unknown" : "unavailable", amount, error: err.code };
    throw err;
  }
  const claimed = await query<{ id: string }>(
    `UPDATE payment_plan_instalments SET status = 'processing', charge_minor = $2, updated_at = NOW() WHERE id = $1 AND status = $3 AND attempts = $4 RETURNING id`,
    [item.id, amount, item.status, item.attempts]
  );
  if (claimed.length === 0) return { outcome: "unknown", amount };
  const res = await chargeSavedOnce({
    dataId: p.user_id, key: `${item.id}:${item.attempts}:${amount}`, source: { kind: "instalment", id: item.id }, invoiceId: p.invoice_id, accountId: method.accountId, providerId: method.provider, paymentRef: method.paymentRef,
    amountMinor: amount, currency: p.currency, description: `Payment ${item.seq} of ${p.instalment_count} for invoice ${p.invoice_number}`,
    // The customer may have paid by link while the answer was lost: then this is not owed any more.
    stillOwed: async () => {
      const cur = await getInvoice(p.user_id, p.invoice_id);
      if (!cur || cur.status === "void" || cur.status === "paid") return false;
      return instalmentCharge(amounts, Number(item.seq), cur.paid_minor - Number(p.base_paid_minor), cur.outstanding_minor) === amount;
    },
  });
  if (res.outcome === "unknown") {
    logger.warn("instalment outcome unknown", { instalment_id: item.id });
    return { outcome: "unknown", amount };
  }
  if (res.outcome === "unavailable" || res.outcome === "superseded" || res.outcome === "busy") {
    // Nothing was charged: give the instalment back and look at what is owed now.
    await query(`UPDATE payment_plan_instalments SET status = 'scheduled', charge_minor = NULL, updated_at = NOW() WHERE id = $1 AND status = 'processing'`, [item.id]);
    await reconcilePlan(p.user_id, p.invoice_id);
    return res.outcome === "unavailable" ? { outcome: "unavailable", amount, error: res.error } : { outcome: res.outcome === "busy" ? "unknown" : "nothing_due", amount };
  }
  if (res.outcome !== "succeeded") {
    await query(`UPDATE payment_plan_instalments SET status = 'failed', attempts = attempts + 1, error = $2, charge_minor = NULL, updated_at = NOW() WHERE id = $1 AND status = 'processing'`, [item.id, res.error.slice(0, 300)]);
    if (!opts.first) await onFailure(p, { ...item, attempts: Number(item.attempts) + 1 }, amount, res.error, now);
    return { outcome: "failed", amount, error: res.error };
  }
  await query(`UPDATE payment_plan_instalments SET provider_ref = $2, updated_at = NOW() WHERE id = $1`, [item.id, res.providerRef]);
  await recordPayment({ invoiceId: p.invoice_id, provider: res.providerId, providerRef: res.providerRef, amountMinor: amount, currency: p.currency, accountId: res.accountId });
  await query(`UPDATE payment_plan_instalments SET status = 'paid', paid_at = NOW(), error = NULL, updated_at = NOW() WHERE id = $1 AND status = 'processing'`, [item.id]);
  await afterPaid(p.user_id, p.id, Number(item.seq), amount);
  return { outcome: "paid", amount };
}

async function afterPaid(dataId: string, planId: string, seq: number, amount: number): Promise<void> {
  const plan = await getPlan(dataId, planId);
  if (!plan) return;
  await emitEvent(dataId, { type: "payment_plan.instalment_paid", entity: "payment_plan", entityId: planId, data: { invoice_id: plan.invoice_id, contact_id: plan.contact_id, seq, amount_minor: amount, currency: plan.currency, remaining_minor: plan.remaining_minor } });
  await sendPlanPaid(dataId, plan, amount, plan.remaining_minor).catch(() => false);
}

async function onFailure(p: PlanRow, item: Pick<ItemRow, "id" | "seq" | "due_at"> & { attempts: number }, amount: number, reason: string, now: Date): Promise<void> {
  const retry = nextRetryAt(new Date(item.due_at), item.attempts, now);
  await emitEvent(p.user_id, { type: "payment_plan.instalment_failed", entity: "payment_plan", entityId: p.id, data: { invoice_id: p.invoice_id, contact_id: p.contact_id, seq: Number(item.seq), amount_minor: amount, currency: p.currency, reason, attempts: item.attempts, final: retry === null } });
  const link = await planLink(p.user_id, { id: p.id, contact_email: p.contact_email });
  await sendPlanFailed(p.user_id, { id: p.id, contact_id: p.contact_id, invoice_number: p.invoice_number, currency: p.currency, total_minor: Number(p.total_minor), instalment_count: Number(p.instalment_count) }, amount, link.url).catch(() => false);
  if (retry) {
    await query(`UPDATE payment_plans SET status = 'past_due', next_action_at = $2, updated_at = NOW() WHERE id = $1 AND status IN ('active', 'past_due')`, [p.id, retry.toISOString()]);
    return;
  }
  const flipped = await query<{ id: string }>(`UPDATE payment_plans SET status = 'defaulted', next_action_at = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('active', 'past_due') RETURNING id`, [p.id]);
  if (flipped.length > 0) {
    await unparkInvoice(p.user_id, p.invoice_id, now);
    await enqueueNotification(p.user_id, { channel: "in_app", recipient: p.user_id, subject: `Payment plan needs you: invoice ${p.invoice_number}`, body: `Payment ${item.seq} was declined and no tries are left. Ordinary reminders are back on for the invoice.`, data: { kind: "payment_plan.defaulted", category: "billing", plan_id: p.id, href: "/billing?tab=plans" } }).catch(() => undefined);
  }
}

/** The plan no longer manages the invoice: what is left is due now and ordinary reminders apply again. */
async function unparkInvoice(dataId: string, invoiceId: string, now: Date): Promise<void> {
  await query(`UPDATE invoices SET due_at = $3, reminder_count = 0, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status NOT IN ('paid', 'void') AND reminder_count = 99`, [invoiceId, dataId, now.toISOString()]);
}

/* ── reconcile (after any payment on the invoice) ────────────────────── */

/** Tick off instalments the paid total covers and close the plan when the invoice is settled. Idempotent. */
export async function reconcilePlan(dataId: string, invoiceId: string): Promise<void> {
  if (!(await tableExists("payment_plans"))) return;
  const p = await queryOne<PlanRow>(`${SEL} WHERE p.user_id = $1 AND p.invoice_id = $2 AND p.status = ANY($3::text[]) LIMIT 1`, [dataId, invoiceId, [...PLAN_OPEN_STATUSES]]);
  if (!p) return;
  const settled = p.invoice_status === "paid" || invoiceLeft(p) <= 0;
  if (p.invoice_status === "void") {
    await endPlan(p, "cancelled", "Invoice voided");
    return;
  }
  // Nobody is charging this plan right now: instalments left without an outcome take the one that is known by now.
  if (!p.lock_until || new Date(p.lock_until).getTime() < Date.now()) await releaseSettledItems(p);
  const items = await itemRows(p.id);
  const amounts = items.map((i) => Number(i.amount_minor));
  const paid = Number(p.invoice_paid) - Number(p.base_paid_minor);
  // Settled by money: every instalment is paid. Settled by a credit: only those some money went to, the rest end with the plan.
  const byMoney = Number(p.invoice_paid) >= Number(p.invoice_total);
  const covered = !settled ? coveredCount(amounts, paid) : byMoney ? items.length : reachedCount(amounts, paid);
  for (const i of items) {
    if (Number(i.seq) > covered || i.status === "paid" || i.status === "cancelled" || i.status === "processing") continue;
    const flipped = await query<{ id: string }>(`UPDATE payment_plan_instalments SET status = 'paid', paid_at = NOW(), error = NULL, updated_at = NOW() WHERE id = $1 AND status IN ('scheduled', 'failed') RETURNING id`, [i.id]);
    if (flipped.length > 0) await emitEvent(dataId, { type: "payment_plan.instalment_paid", entity: "payment_plan", entityId: p.id, data: { invoice_id: invoiceId, contact_id: p.contact_id, seq: Number(i.seq), amount_minor: settled && !byMoney ? Math.min(Number(i.amount_minor), Math.max(0, paid - amounts.slice(0, Number(i.seq) - 1).reduce((a, b) => a + b, 0))) : Number(i.amount_minor), currency: p.currency } });
  }
  if (settled) {
    // A plan no money came in on did not complete: the invoice was credited instead.
    if (byMoney || paid > 0) await endPlan(p, "completed", byMoney ? null : "Invoice credited");
    else await endPlan(p, "cancelled", "Invoice credited");
    return;
  }
  // A late payment catches the plan up again.
  const behind = items.some((i) => Number(i.seq) > covered && new Date(i.due_at).getTime() < Date.now() && i.status === "failed");
  if (!behind && (p.status === "past_due" || p.status === "defaulted") && covered > 0) {
    await query(`UPDATE payment_plans SET status = 'active', updated_at = NOW() WHERE id = $1 AND status IN ('past_due', 'defaulted')`, [p.id]);
    await parkInvoice(p);
    await schedule(p.id, new Date());
  } else if (p.status === "active") await schedule(p.id, new Date());
}

/** Instalments whose charge lost its answer, once the answer is known (the charge sweep or a webhook found it). */
async function releaseSettledItems(p: PlanRow): Promise<void> {
  for (const i of (await itemRows(p.id)).filter((x) => x.status === "processing")) {
    const c = await queryOne<{ status: string; provider_ref: string | null }>(`SELECT status, provider_ref FROM payment_charges WHERE user_id = $1 AND source_kind = 'instalment' AND source_id = $2 ORDER BY created_at DESC LIMIT 1`, [p.user_id, i.id]);
    if (c?.status === "succeeded") {
      const done = await query<{ id: string }>(`UPDATE payment_plan_instalments SET status = 'paid', paid_at = NOW(), error = NULL, provider_ref = $2, updated_at = NOW() WHERE id = $1 AND status = 'processing' RETURNING id`, [i.id, c.provider_ref]);
      if (done.length > 0) await afterPaid(p.user_id, p.id, Number(i.seq), Number(i.charge_minor ?? i.amount_minor));
    } else if (!c || c.status === "failed" || c.status === "not_charged") {
      await query(`UPDATE payment_plan_instalments SET status = 'scheduled', charge_minor = NULL, updated_at = NOW() WHERE id = $1 AND status = 'processing' AND ($2::boolean OR updated_at < NOW() - INTERVAL '15 minutes')`, [i.id, Boolean(c)]);
    }
  }
}

async function endPlan(p: PlanRow, status: "completed" | "cancelled", reason: string | null): Promise<boolean> {
  const flipped = await query<{ id: string }>(
    `UPDATE payment_plans SET status = $2::text, open_key = $2::text || ':' || id, next_action_at = NULL, completed_at = CASE WHEN $2::text = 'completed' THEN NOW() ELSE completed_at END,
            cancelled_at = CASE WHEN $2::text = 'cancelled' THEN NOW() ELSE cancelled_at END, cancel_reason = $3, updated_at = NOW()
      WHERE id = $1 AND status = ANY($4::text[]) RETURNING id`,
    [p.id, status, reason, [...PLAN_OPEN_STATUSES]]
  );
  if (flipped.length === 0) return false;
  await query(`UPDATE payment_plan_instalments SET status = 'cancelled', updated_at = NOW() WHERE plan_id = $1 AND status IN ('scheduled', 'failed')`, [p.id]);
  // The card was only for this plan.
  if (p.method_id) await removeMethod(p.user_id, p.method_id, "system").catch(() => undefined);
  await emitEvent(p.user_id, { type: status === "completed" ? "payment_plan.completed" : "payment_plan.cancelled", entity: "payment_plan", entityId: p.id, data: { invoice_id: p.invoice_id, contact_id: p.contact_id, reason } });
  return true;
}

/* ── early payoff, cancel, pay link ──────────────────────────────────── */

/** Settle an interrupted charge before anything else touches the plan. */
async function settleProcessing(p: PlanRow, now: Date): Promise<void> {
  const items = await itemRows(p.id);
  if (!items.some((i) => i.status === "processing")) return;
  const r = await chargeDue(p, now);
  if (r.outcome === "unknown" || r.outcome === "unavailable" || r.outcome === "no_method") throw new PayFlexError("busy", "An earlier payment is still being checked; try again later", 409);
}

/** Charge everything that is left to the saved method. */
export async function payOffPlan(dataId: string, id: string, now: Date = new Date()): Promise<PlanDTO> {
  return withPlan(dataId, id, ["active", "past_due", "defaulted"], now, async (p) => {
    await settleProcessing(p, now);
    const inv = await getInvoice(dataId, p.invoice_id);
    if (!inv) throw new PayFlexError("not_found", "Invoice not found", 404);
    const amount = inv.outstanding_minor;
    if (amount <= 0) {
      await reconcilePlan(dataId, p.invoice_id);
      return (await getPlan(dataId, id)) as PlanDTO;
    }
    const left = Number(p.total_minor) - Math.max(0, inv.paid_minor - Number(p.base_paid_minor));
    const charge = Math.min(amount, left);
    if (charge <= 0) throw new PayFlexError("over_consent", "The customer did not agree to more than the plan total", 409);
    const method = await chargeableMethod(dataId, p.method_id);
    if (!method) throw new PayFlexError("no_method", "No saved card. Send the pay link instead.", 409);
    if (method.provider === "simulated" && !simulatedPaymentsAllowed()) throw new PayFlexError("not_available", "Simulated payments are off here", 403);
    const res = await chargeSavedOnce({
      dataId, key: `${p.id}:payoff:${p.payoff_attempt}:${charge}`, source: { kind: "payoff", id: p.id }, invoiceId: p.invoice_id, accountId: method.accountId, providerId: method.provider, paymentRef: method.paymentRef,
      amountMinor: charge, currency: p.currency, description: `Remaining balance of invoice ${p.invoice_number}`,
      stillOwed: async () => ((await getInvoice(dataId, p.invoice_id))?.outstanding_minor ?? 0) >= charge,
    });
    // Outcome unknown: the next try asks for the same payment again instead of charging.
    if (res.outcome === "busy") throw new PayFlexError("busy", "An earlier payment is still being checked; try again later", 409);
    if (res.outcome === "unknown") throw new PayFlexError("outcome_unknown", "The payment could not be confirmed yet. Try again in a few minutes.", 502);
    if (res.outcome === "unavailable") throw new PayFlexError("provider_unavailable", "Payment is not available right now", 501);
    // Never charged, and less is owed now: the next try asks for what is left.
    if (res.outcome === "superseded") {
      await reconcilePlan(dataId, p.invoice_id);
      throw new PayFlexError("amount_changed", "The balance changed. Check the plan and try again.", 409);
    }
    if (res.outcome !== "succeeded") {
      await query(`UPDATE payment_plans SET payoff_attempt = payoff_attempt + 1 WHERE id = $1`, [p.id]);
      throw new PayFlexError(res.outcome === "failed" && res.error === "authentication_required" ? "authentication_required" : "card_declined", "The card was declined", 402);
    }
    await recordPayment({ invoiceId: p.invoice_id, provider: res.providerId, providerRef: res.providerRef, amountMinor: charge, currency: p.currency, accountId: res.accountId });
    await reconcilePlan(dataId, p.invoice_id);
    const out = (await getPlan(dataId, id)) as PlanDTO;
    await sendPlanPaid(dataId, out, charge, out.remaining_minor).catch(() => false);
    return out;
  });
}

export async function cancelPlan(dataId: string, id: string, reason: string | null, now: Date = new Date()): Promise<PlanDTO> {
  return withPlan(dataId, id, PLAN_OPEN_STATUSES, now, async (p) => {
    await settleProcessing(p, now);
    const cur = await planRow(p.id);
    if (cur && PLAN_OPEN_STATUSES.includes(cur.status)) {
      await endPlan(cur, "cancelled", reason?.slice(0, 300) ?? null);
      await unparkInvoice(dataId, p.invoice_id, now);
    }
    return (await getPlan(dataId, id)) as PlanDTO;
  });
}

/** Pay link for exactly the next unpaid instalment. Null when nothing is open. */
export async function nextPayUrl(dataId: string, id: string): Promise<string | null> {
  const plan = await getPlan(dataId, id);
  if (!plan || !["active", "past_due", "defaulted"].includes(plan.status)) return null;
  // A charge without an outcome: paying the next one now could pay twice.
  if (plan.instalments.some((i) => i.status === "processing")) throw new PayFlexError("payment_being_checked", "An earlier payment is still being checked", 409);
  const item = plan.instalments.find((i) => i.status === "scheduled" || i.status === "failed");
  const inv = await getInvoice(dataId, plan.invoice_id);
  if (!item || !inv) return null;
  const p = await planRow(id, dataId);
  const amount = instalmentCharge(plan.instalments.map((i) => i.amount_minor), item.seq, inv.paid_minor - Number(p?.base_paid_minor ?? 0), inv.outstanding_minor);
  if (amount <= 0) return null;
  try {
    return (await createPayLink(dataId, plan.invoice_id, { amountMinor: amount })).url;
  } catch (err) {
    if (err instanceof PaymentBeingCheckedError) throw new PayFlexError("payment_being_checked", err.message, 409);
    if (err instanceof PaymentsNotSetUpError) throw new PayFlexError("not_available", "Online payment is not available", 403);
    throw err;
  }
}

/** Staff: try a declined instalment again now. */
export async function retryPlan(dataId: string, id: string, now: Date = new Date()): Promise<{ plan: PlanDTO; outcome: Outcome["outcome"] }> {
  const outcome = await withPlan(dataId, id, ["active", "past_due", "defaulted"], now, async (p) => (await chargeDue(p, now)).outcome);
  if (outcome === "paid") await reconcilePlan(dataId, (await getPlan(dataId, id))?.invoice_id ?? "");
  return { plan: (await getPlan(dataId, id)) as PlanDTO, outcome };
}

/* ── sweep ───────────────────────────────────────────────────────────── */

export interface PlanSweepResult { scanned: number; paid: number; failed: number; reminded: number; errors: number }

/** Cron: charge due instalments, send reminders and pay links. */
export async function runDuePlans(limit = 100, now: Date = new Date()): Promise<PlanSweepResult> {
  const out: PlanSweepResult = { scanned: 0, paid: 0, failed: 0, reminded: 0, errors: 0 };
  if (!(await tableExists("payment_plans"))) return out;
  const due = await query<{ id: string }>(`SELECT id FROM payment_plans WHERE status IN ('active', 'past_due') AND next_action_at IS NOT NULL AND next_action_at <= $1 ORDER BY next_action_at ASC LIMIT $2`, [now.toISOString(), Math.min(Math.max(limit, 1), 500)]);
  for (const { id } of due) {
    out.scanned++;
    const p = await lockPlan(id, ["active", "past_due"], now);
    if (!p) continue;
    try {
      await stepPlan(p, now, out);
    } catch (err) {
      out.errors++;
      logger.error("payment plan step failed", { plan_id: id, err: err instanceof Error ? err.message : String(err) });
      await query(`UPDATE payment_plans SET next_action_at = $2 WHERE id = $1 AND next_action_at <= $3`, [id, new Date(now.getTime() + 3_600_000).toISOString(), now.toISOString()]).catch(() => undefined);
    } finally {
      await unlockPlan(p);
    }
  }
  return out;
}

async function stepPlan(p: PlanRow, now: Date, out: PlanSweepResult): Promise<void> {
  const items = await itemRows(p.id);
  const item = items.find((i) => i.status === "scheduled" || i.status === "failed" || i.status === "processing");
  if (!item) {
    await reconcilePlan(p.user_id, p.invoice_id);
    // Nothing is left to collect (a refund after the last payment): it must not be looked at every time.
    await query(`UPDATE payment_plans SET next_action_at = NULL WHERE id = $1 AND next_action_at <= $2`, [p.id, now.toISOString()]);
    return;
  }
  const dueAt = new Date(item.due_at);
  if (dueAt.getTime() > now.getTime()) {
    if (!item.reminded_at && dueAt.getTime() - PLAN_REMINDER_DAYS * DAY_MS <= now.getTime()) await remind(p, item, itemDue(p, items, item), now, out);
    await schedule(p.id, now);
    return;
  }
  const r = p.autopay && p.method_id ? await chargeDue(p, now) : null;
  if (!r && item.status === "processing") {
    // The card is gone; wait until the charge that was under way has an outcome.
    await releaseSettledItems(p);
    await query(`UPDATE payment_plans SET next_action_at = $2 WHERE id = $1`, [p.id, new Date(now.getTime() + 3_600_000).toISOString()]);
    return;
  }
  // Its payment account was disconnected: the customer gets links instead, as if no card were saved.
  const linkNow = r?.outcome === "unavailable" && (r.error === "account_disconnected" || r.error === "account_missing") && item.status !== "processing";
  if (r && !linkNow) {
    if (r.outcome === "paid") {
      out.paid++;
      await reconcilePlan(p.user_id, p.invoice_id);
      await query(`UPDATE payment_plans SET status = 'active', updated_at = NOW() WHERE id = $1 AND status = 'past_due'`, [p.id]);
      await schedule(p.id, now);
    } else if (r.outcome === "failed") out.failed++;
    else if (r.outcome === "nothing_due") await schedule(p.id, now);
    else await query(`UPDATE payment_plans SET next_action_at = $2 WHERE id = $1`, [p.id, new Date(now.getTime() + 3_600_000).toISOString()]);
    return;
  }
  // The customer pays each instalment with a link: remind on the due date, then every retry day, then hand over.
  const attempts = Number(item.attempts) + 1;
  const bumped = await query<{ id: string }>(`UPDATE payment_plan_instalments SET status = 'failed', attempts = $2, error = 'awaiting_payment', updated_at = NOW() WHERE id = $1 AND attempts = $3 AND status IN ('scheduled', 'failed') RETURNING id`, [item.id, attempts, item.attempts]);
  if (bumped.length === 0) return;
  out.failed++;
  await onFailure(p, { id: item.id, seq: item.seq, due_at: item.due_at, attempts }, itemDue(p, items, item), "awaiting_payment", now);
}

/** What an instalment asks for now. */
function itemDue(p: PlanRow, items: ItemRow[], item: ItemRow): number {
  return instalmentsDue(items.map((i) => Number(i.amount_minor)), Number(p.invoice_paid) - Number(p.base_paid_minor), invoiceLeft(p))[items.indexOf(item)] ?? 0;
}

async function remind(p: PlanRow, item: ItemRow, amount: number, now: Date, out: PlanSweepResult): Promise<void> {
  const claimed = await query<{ id: string }>(`UPDATE payment_plan_instalments SET reminded_at = $2 WHERE id = $1 AND reminded_at IS NULL RETURNING id`, [item.id, now.toISOString()]);
  if (claimed.length === 0) return;
  const link = await planLink(p.user_id, { id: p.id, contact_email: p.contact_email });
  await sendPlanReminder(p.user_id, { id: p.id, contact_id: p.contact_id, invoice_number: p.invoice_number, currency: p.currency, total_minor: Number(p.total_minor), instalment_count: Number(p.instalment_count) }, amount, item.due_at, link.url).catch(() => false);
  out.reminded++;
}



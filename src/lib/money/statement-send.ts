import { isUndefinedColumn, query, queryOne } from "@/lib/dsql";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { optedOutOf } from "@/lib/notifications/optouts";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { appOrigin, issueShareToken } from "@/lib/share-tokens";
import { hasRefundSql, outstandingSql } from "./credits";
import { unpaidOnlineOrderSql } from "./dunning";
import { emailGreeting, emailMoney, recipientI18n } from "./email-locale";
import { businessName } from "./quotes";

/**
 * Account statements by email: one message with everything a customer still has to pay and a link to their own page,
 * where each open invoice can be paid.
 *
 * The figure is the sum of the open invoices, chosen exactly as the automatic reminders choose them (see dunning.ts),
 * in the list, in the email and in the check before sending. It is not the account balance on the PDF, which also
 * counts credit that belongs to no invoice.
 */

/** A customer gets one statement in this time, however often it is asked for. */
export const STATEMENT_REST_HOURS = 20;
export const MAX_STATEMENTS = 50;
/** One row per customer and currency. */
const MAX_OWING_ROWS = 2000;
/** The link acts as the customer, so it lasts as long as any other portal link. */
const LINK_DAYS = 14;

export type StatementSkip = "not_found" | "no_email" | "nothing_owing" | "opted_out" | "sent_recently" | "failed";

export const STATEMENT_SKIP_TEXT: Record<StatementSkip, string> = {
  not_found: "This customer was not found. They may have been deleted.",
  no_email: "This customer has no email address.",
  nothing_owing: "This customer has no open invoices to pay.",
  opted_out: "This customer asked not to be emailed.",
  sent_recently: "A statement was already emailed to this customer in the last 20 hours.",
  failed: "The statement could not be sent. Try again.",
};

export interface OwedAmount {
  currency: string;
  owed_minor: number;
  invoices: number;
  overdue: number;
}

export interface OwingCustomer {
  contact_id: string;
  name: string;
  company: string | null;
  email: string | null;
  owed: OwedAmount[];
  oldest_due_at: string | null;
  last_statement_sent_at: string | null;
  /** Why this customer cannot be sent one now; null when they can. */
  blocked: Extract<StatementSkip, "no_email" | "opted_out" | "sent_recently"> | null;
}

export interface OwingRow {
  contact_id: string;
  full_name: string;
  company: string | null;
  email: string | null;
  opted_out: boolean | null;
  last_statement_sent_at: string | Date | null;
  currency: string;
  owed: string | number;
  invoices: string | number;
  overdue: string | number;
  oldest_due_at: string | Date | null;
}

const iso = (v: string | Date | null): string | null => (v === null ? null : new Date(v).toISOString());

/** Pure: one entry per customer with an amount per currency, the longest overdue first. */
export function groupOwing(rows: readonly OwingRow[], now: Date): OwingCustomer[] {
  const by = new Map<string, OwingCustomer>();
  for (const r of rows) {
    let c = by.get(r.contact_id);
    if (!c) {
      const last = iso(r.last_statement_sent_at);
      const email = r.email?.trim() || null;
      const recent = last !== null && now.getTime() - Date.parse(last) < STATEMENT_REST_HOURS * 3_600_000;
      c = {
        contact_id: r.contact_id, name: r.full_name, company: r.company, email, owed: [], oldest_due_at: null, last_statement_sent_at: last,
        blocked: !email ? "no_email" : r.opted_out ? "opted_out" : recent ? "sent_recently" : null,
      };
      by.set(r.contact_id, c);
    }
    c.owed.push({ currency: r.currency, owed_minor: Number(r.owed), invoices: Number(r.invoices), overdue: Number(r.overdue) });
    const due = iso(r.oldest_due_at);
    if (due && (!c.oldest_due_at || due < c.oldest_due_at)) c.oldest_due_at = due;
  }
  for (const c of by.values()) c.owed.sort((a, b) => a.currency.localeCompare(b.currency));
  return [...by.values()].sort((a, b) => (a.oldest_due_at ?? "9").localeCompare(b.oldest_due_at ?? "9") || a.name.localeCompare(b.name));
}

async function owingRows(dataId: string, now: Date, contactId: string | null): Promise<OwingRow[]> {
  const read = (lastSent: string) =>
    query<OwingRow>(
      `SELECT c.id AS contact_id, c.full_name, c.company, c.email, ${lastSent} AS last_statement_sent_at,
              (COALESCE(c.invoice_reminders_opt_out, FALSE) OR EXISTS (
                SELECT 1 FROM contact_optouts x WHERE x.user_id = c.user_id AND x.channel IN ('email', 'all') AND (x.contact_id = c.id OR LOWER(x.email) = LOWER(c.email)))) AS opted_out,
              o.currency, o.owed, o.invoices, o.overdue, o.oldest_due_at
         FROM (SELECT w.contact_id, w.currency, SUM(w.owed) AS owed, COUNT(*) AS invoices, COUNT(*) FILTER (WHERE w.due_at < $2) AS overdue, MIN(w.due_at) AS oldest_due_at
                 FROM (SELECT i.contact_id, i.currency, i.due_at, ${outstandingSql("i")} AS owed FROM invoices i
                        WHERE i.user_id = $1 AND i.contact_id IS NOT NULL${contactId ? " AND i.contact_id = $3" : ""} AND i.status IN ('sent', 'partially_paid', 'overdue')
                          AND NOT ${hasRefundSql("i")} AND NOT ${unpaidOnlineOrderSql("i")}) w
                WHERE w.owed > 0 GROUP BY w.contact_id, w.currency) o
         JOIN crm_contacts c ON c.id = o.contact_id AND c.user_id = $1 AND c.deleted_at IS NULL
        ORDER BY o.oldest_due_at ASC NULLS LAST, c.id ASC LIMIT ${MAX_OWING_ROWS}`,
      contactId ? [dataId, now.toISOString(), contactId] : [dataId, now.toISOString()]
    );
  return read("c.last_statement_sent_at").catch((err: unknown) => {
    if (!isUndefinedColumn(err)) throw err;
    return read("NULL::timestamptz");
  });
}

/** Everyone with an open invoice to pay. `more` is true when the list was too long to show whole. */
export async function listOwing(dataId: string, now = new Date()): Promise<{ customers: OwingCustomer[]; more: boolean }> {
  const rows = await owingRows(dataId, now, null);
  return { customers: groupOwing(rows, now), more: rows.length >= MAX_OWING_ROWS };
}

export type StatementResult = { ok: true; to: string; name: string } | { ok: false; reason: StatementSkip; name: string | null };

/** Email one customer what they still have to pay. Always goes to the address on their record. */
export async function sendStatement(dataId: string, contactId: string, now = new Date()): Promise<StatementResult> {
  const contact = await queryOne<{ id: string; full_name: string; email: string | null }>(
    `SELECT id, full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [contactId, dataId]
  );
  if (!contact) return { ok: false, reason: "not_found", name: null };
  const skip = (reason: StatementSkip): StatementResult => ({ ok: false, reason, name: contact.full_name });

  const [owing] = groupOwing(await owingRows(dataId, now, contactId), now);
  if (!owing) return skip("nothing_owing");
  if (owing.blocked) return skip(owing.blocked);
  const to = owing.email;
  if (!to) return skip("no_email");
  if (await optedOutOf(dataId, "email", { contactId, email: to })) return skip("opted_out");

  // Claimed before anything is written, so two people pressing Send at once make one email.
  const claimedAt = now.toISOString();
  const claimed = await query<{ id: string }>(
    `UPDATE crm_contacts SET last_statement_sent_at = $3
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND (last_statement_sent_at IS NULL OR last_statement_sent_at < $4) RETURNING id`,
    [contactId, dataId, claimedAt, new Date(now.getTime() - STATEMENT_REST_HOURS * 3_600_000).toISOString()]
  ).catch((err: unknown) => {
    if (!isUndefinedColumn(err)) throw err;
    throw new Error("Emailing statements needs a database update that has not been applied yet.");
  });
  if (claimed.length === 0) return skip("sent_recently");

  try {
    const [link, from, i18n] = await Promise.all([
      issueShareToken(dataId, "portal", contactId, LINK_DAYS, { recipient: to }),
      businessName(dataId),
      recipientI18n(dataId, { contactId }),
    ]);
    const url = `${appOrigin()}/p/c/${link.token}`;
    const overdue = owing.owed.reduce((s, o) => s + o.overdue, 0);
    const mail = renderEmail("accountStatement", i18n.locale, {
      greeting: emailGreeting(i18n.locale, contact.full_name),
      from,
      balances: owing.owed.map((o) => emailText("email.accountStatement.line", i18n.locale, { amount: emailMoney(i18n, o.owed_minor, o.currency), count: o.invoices })).join("\n"),
      overdueLine: overdue > 0 ? emailText("email.accountStatement.overdueLine", i18n.locale, { count: overdue }) : "",
      url,
    });
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: to,
      subject: mail.subject,
      body: mail.body,
      data: { kind: "statement", contact_id: contactId, url, locale: i18n.locale },
    });
  } catch (err) {
    // Nothing went out: the customer can be sent one straight away.
    await query(`UPDATE crm_contacts SET last_statement_sent_at = $3 WHERE id = $1 AND user_id = $2 AND last_statement_sent_at = $4`, [contactId, dataId, owing.last_statement_sent_at, claimedAt]).catch((e: unknown) =>
      console.error("[statements] could not give the claim back:", e instanceof Error ? e.message : e)
    );
    throw err;
  }
  return { ok: true, to, name: contact.full_name };
}

export interface StatementBatch {
  sent: Array<{ contact_id: string; name: string; to: string }>;
  skipped: Array<{ contact_id: string; name: string | null; reason: StatementSkip; detail: string }>;
}

/** Send to the chosen customers, a few at a time. One that fails never stops the others. */
export async function sendStatements(dataId: string, contactIds: readonly string[], now = new Date()): Promise<StatementBatch> {
  const ids = [...new Set(contactIds)].slice(0, MAX_STATEMENTS);
  const out: StatementBatch = { sent: [], skipped: [] };
  for (let i = 0; i < ids.length; i += 5) {
    const part = ids.slice(i, i + 5);
    const results = await Promise.all(
      part.map((id) =>
        sendStatement(dataId, id, now).catch((err: unknown): StatementResult => {
          console.error(`[statements] contact ${id} failed:`, err instanceof Error ? err.message : err);
          return { ok: false, reason: "failed", name: null };
        })
      )
    );
    results.forEach((r, n) => {
      if (r.ok) out.sent.push({ contact_id: part[n], name: r.name, to: r.to });
      else out.skipped.push({ contact_id: part[n], name: r.name, reason: r.reason, detail: STATEMENT_SKIP_TEXT[r.reason] });
    });
  }
  return out;
}

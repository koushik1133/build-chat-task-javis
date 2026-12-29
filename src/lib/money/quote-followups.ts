import { isUndefinedColumn, query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { optedOutOf } from "@/lib/notifications/optouts";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { parseOrgSettings } from "@/lib/org-settings";
import { issueShareToken } from "@/lib/share-tokens";
import { DAY_MS } from "./dunning";
import { emailDate, emailGreeting, emailMoney, recipientI18n } from "./email-locale";
import { DEFAULT_QUOTE_FOLLOWUP_DAYS, MAX_FOLLOWUP_DAY, toBillingSettings } from "./settings";

/**
 * Follow-ups on quotes nobody has answered.
 *
 * Off until a workspace turns it on (`quote_followups_enabled`). Days count from the last time a person sent the
 * quote, and sending it again starts them over. Each step is claimed with a conditional UPDATE, so overlapping runs
 * send it once, and two follow-ups are never less than 20 hours apart. Safe to call from every cron tick.
 */

/** A step missed by more than this is dropped. Turning follow-ups on must not email everyone who was ever sent a quote. */
export const FOLLOWUP_GRACE_DAYS = 3;
const REST_MS = 20 * 3_600_000;
const PAGE = 500;
const MAX_PAGES = 20;
/** SQL: a quote already turned into an invoice keeps its status, but nobody is waiting for an answer to it any more. */
const notInvoiced = (quote: string) => `NOT EXISTS (SELECT 1 FROM invoices qi WHERE qi.quote_id = ${quote}.id AND qi.user_id = ${quote}.user_id AND qi.status <> 'void')`;

/**
 * Pure: the follow-up step (1-based) to send now, or 0 for none. Steps that passed while nothing ran are skipped, not
 * sent one after the other: only the latest one counts, and only while it is still fresh.
 */
export function dueFollowupStep(sentAt: Date, now: Date, count: number, days: readonly number[] = DEFAULT_QUOTE_FOLLOWUP_DAYS): number {
  const sorted = [...days].sort((a, b) => a - b);
  const age = now.getTime() - sentAt.getTime();
  let step = 0;
  for (const d of sorted) {
    if (age >= d * DAY_MS) step++;
    else break;
  }
  if (step === 0 || step <= count) return 0;
  return age < (sorted[step - 1] + FOLLOWUP_GRACE_DAYS) * DAY_MS ? step : 0;
}

interface Candidate {
  id: string;
  user_id: string;
  number: string;
  currency: string;
  total_minor: string | number;
  valid_until: string | Date | null;
  sent: string | Date;
  followup_count: number | string | null;
  last_followup_at: string | Date | null;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  settings: string | null;
  business: string | null;
}

export interface FollowupResult {
  scanned: number;
  sent: number;
  /** Due, but the customer has no address or asked for no more email. */
  skipped: number;
}

/** Unanswered quotes in workspaces that turned follow-ups on, a page at a time so quotes not due yet never crowd out those that are. */
function candidates(after: string, now: Date): Promise<Candidate[]> {
  return query<Candidate>(
    `SELECT q.id, q.user_id, q.number, q.currency, q.total_minor, q.valid_until, COALESCE(q.last_sent_at, q.sent_at) AS sent,
            q.followup_count, q.last_followup_at, q.contact_id, c.full_name AS contact_name, c.email AS contact_email, o.settings, o.name AS business
       FROM quotes q
       JOIN organizations o ON o.owner_user_id = q.user_id
       LEFT JOIN crm_contacts c ON c.id = q.contact_id AND c.user_id = q.user_id AND c.deleted_at IS NULL
      WHERE q.status IN ('sent', 'viewed') AND q.id > $1
        AND o.archived_at IS NULL AND o.settings LIKE '%"quote_followups_enabled":true%'
        AND COALESCE(q.followups_stopped, FALSE) = FALSE
        AND COALESCE(q.last_sent_at, q.sent_at) <= $2 AND COALESCE(q.last_sent_at, q.sent_at) > $3
        AND (q.valid_until IS NULL OR q.valid_until > $4)
        AND (q.last_followup_at IS NULL OR q.last_followup_at < $5)
        AND (q.contact_id IS NULL OR c.id IS NOT NULL) AND ${notInvoiced("q")}
      ORDER BY q.id ASC LIMIT ${PAGE}`,
    [
      after,
      new Date(now.getTime() - DAY_MS).toISOString(),
      new Date(now.getTime() - (MAX_FOLLOWUP_DAY + FOLLOWUP_GRACE_DAYS) * DAY_MS).toISOString(),
      now.toISOString(),
      new Date(now.getTime() - REST_MS).toISOString(),
    ]
  );
}

/** Who the quote was last emailed to: only that address can accept it from the link. */
async function quoteRecipient(q: Candidate): Promise<string | null> {
  const bound = await queryOne<{ recipient: string | null }>(
    `SELECT recipient FROM share_tokens WHERE user_id = $1 AND kind = 'quote' AND entity_id = $2 AND revoked_at IS NULL AND recipient IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
    [q.user_id, q.id]
  ).catch((err: unknown) => {
    if (!isUndefinedColumn(err)) throw err;
    return null;
  });
  return bound?.recipient?.trim() || q.contact_email?.trim() || null;
}

export async function sendQuoteFollowups(limit = 100, now = new Date()): Promise<FollowupResult> {
  const cap = Math.min(Math.max(Math.floor(limit), 1), 500);
  const out: FollowupResult = { scanned: 0, sent: 0, skipped: 0 };
  let after = "";
  for (let p = 0; p < MAX_PAGES && out.sent < cap; p++) {
    const rows = await candidates(after, now).catch((err: unknown) => {
      // Before the migration, or a database error: nobody is followed up, and the log says why.
      console.error("[quote-followups] candidate query failed:", err instanceof Error ? err.message : err);
      return [] as Candidate[];
    });
    out.scanned += rows.length;
    for (const q of rows) {
      if (out.sent >= cap) break;
      try {
        const r = await followUp(q, now);
        if (r === "sent") out.sent++;
        else if (r === "skipped") out.skipped++;
      } catch (err) {
        console.error(`[quote-followups] quote ${q.id} failed:`, err instanceof Error ? err.message : err);
      }
    }
    if (rows.length < PAGE) break;
    after = rows[rows.length - 1].id;
  }
  return out;
}

async function followUp(q: Candidate, now: Date): Promise<"sent" | "skipped" | "none"> {
  const settings = toBillingSettings(parseOrgSettings(q.settings));
  if (!settings.quote_followups_enabled) return "none";
  const count = Number(q.followup_count ?? 0);
  const step = dueFollowupStep(new Date(q.sent), now, count, settings.quote_followup_days);
  if (step === 0) return "none";

  const to = await quoteRecipient(q);
  if (!to) return "skipped";
  const toContact = to.toLowerCase() === (q.contact_email ?? "").trim().toLowerCase();
  if (await optedOutOf(q.user_id, "email", { contactId: q.contact_id, email: to })) return "skipped";

  // Everything that could have changed since the row was read is checked again here: answered, stopped, or sent again.
  const claimedAt = now.toISOString();
  const claimed = await query<{ id: string }>(
    `UPDATE quotes SET followup_count = $3, last_followup_at = $4
      WHERE id = $1 AND user_id = $2 AND COALESCE(followup_count, 0) = $5 AND status IN ('sent', 'viewed')
        AND COALESCE(followups_stopped, FALSE) = FALSE AND COALESCE(last_sent_at, sent_at) <= $6
        AND (valid_until IS NULL OR valid_until > $4) AND ${notInvoiced("quotes")} RETURNING id`,
    [q.id, q.user_id, step, claimedAt, count, new Date(now.getTime() - settings.quote_followup_days[step - 1] * DAY_MS).toISOString()]
  );
  if (claimed.length === 0) return "none";

  try {
    const link = await issueShareToken(q.user_id, "quote", q.id, 60, { recipient: to });
    const i18n = await recipientI18n(q.user_id, toContact && q.contact_id ? { contactId: q.contact_id } : { email: to });
    const mail = renderEmail("quoteFollowUp", i18n.locale, {
      greeting: emailGreeting(i18n.locale, toContact ? q.contact_name : null),
      number: q.number,
      amount: emailMoney(i18n, Number(q.total_minor), q.currency),
      from: q.business ?? "Your provider",
      url: link.url,
      validLine: q.valid_until ? `${emailText("email.quoteSent.validLine", i18n.locale, { date: emailDate(i18n, q.valid_until) })}\n` : "",
    });
    await enqueueNotification(q.user_id, {
      channel: "email",
      recipient: to,
      subject: mail.subject,
      body: mail.body,
      data: { kind: "quote_followup", quote_id: q.id, number: q.number, step, url: link.url, locale: i18n.locale },
    });
  } catch (err) {
    // Nothing went out: give the step back so the next run tries it again.
    await query(`UPDATE quotes SET followup_count = $3, last_followup_at = $4 WHERE id = $1 AND user_id = $2 AND followup_count = $5 AND last_followup_at = $6`, [
      q.id, q.user_id, count, q.last_followup_at ? new Date(q.last_followup_at).toISOString() : null, step, claimedAt,
    ]).catch((e: unknown) => console.error("[quote-followups] could not give the step back:", e instanceof Error ? e.message : e));
    throw err;
  }
  await emitEvent(q.user_id, { type: "quote.followup_sent", entity: "quote", entityId: q.id, data: { number: q.number, step, to } });
  return "sent";
}

export interface FollowupState {
  followup_count: number;
  followups_stopped: boolean;
}

/** Add what the quote list shows about follow-ups. Before the migration every quote reads as never followed up. */
export async function withFollowups<T extends { id: string }>(dataId: string, quotes: T[]): Promise<Array<T & FollowupState>> {
  const rows = quotes.length === 0 ? [] : await query<{ id: string; followup_count: number | string | null; followups_stopped: boolean | null }>(
    `SELECT id, followup_count, followups_stopped FROM quotes WHERE user_id = $1 AND id = ANY($2::text[])`,
    [dataId, quotes.map((q) => q.id)]
  ).catch((err: unknown) => {
    if (!isUndefinedColumn(err)) throw err;
    return [];
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return quotes.map((q) => ({ ...q, followup_count: Number(byId.get(q.id)?.followup_count ?? 0), followups_stopped: byId.get(q.id)?.followups_stopped === true }));
}

/** Stop (or resume) the automatic follow-ups on one quote. False when the quote is not this workspace's. */
export async function setFollowupsStopped(dataId: string, quoteId: string, stopped: boolean): Promise<boolean> {
  const rows = await query<{ id: string }>(`UPDATE quotes SET followups_stopped = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id`, [quoteId, dataId, stopped]).catch((err: unknown) => {
    if (!isUndefinedColumn(err)) throw err;
    throw new Error("Follow-ups need a database update that has not been applied yet.");
  });
  return rows.length > 0;
}

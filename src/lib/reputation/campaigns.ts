import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { createTicket } from "@/lib/helpdesk/tickets";
import { renderEmail, renderSms } from "@/lib/i18n/email";
import { logger } from "@/lib/log/logger";
import { unsubscribeContactUrl, unsubscribeOneClickUrl } from "@/lib/marketing/tracking";
import { recipientI18n } from "@/lib/money/email-locale";
import { businessName } from "@/lib/money/quotes";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { canSendMarketing } from "@/lib/privacy/consent";
import { issueShareToken } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { ReputationError } from "./errors";
import { CAMPAIGN_CHANNELS, CAMPAIGN_TRIGGERS, DAY_MS, safeHttpsUrl, type CampaignChannel, type CampaignTrigger } from "./pure";
import { getSettings } from "./settings";
import { partialOf } from "@/lib/validation/partial";

/**
 * Review requests after finished work.
 *
 * Nobody is ever steered away from a public review: the message, the landing page and the public link are the same
 * for every customer, and no rating is asked before the link is shown. The private form is an extra, never a filter.
 * Sending needs marketing consent for the channel, and a customer gets at most one request per cap period
 * (claimed on a row per customer, so two campaigns or two workers cannot both send).
 */

export const CampaignSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    trigger_event: z.enum(CAMPAIGN_TRIGGERS),
    channel: z.enum(CAMPAIGN_CHANNELS),
    delay_hours: z.number().int().min(0).max(24 * 30).default(24),
    frequency_cap_days: z.number().int().min(7).max(365).default(90),
    public_url: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((v) => !v.public_url || safeHttpsUrl(v.public_url) !== null, { path: ["public_url"], message: "Use a full https link" });
export const CampaignPatchSchema = partialOf(z
  .object({ name: z.string().trim().min(1).max(120), channel: z.enum(CAMPAIGN_CHANNELS), delay_hours: z.number().int().min(0).max(24 * 30), frequency_cap_days: z.number().int().min(7).max(365), public_url: z.string().trim().max(500).nullable(), active: z.boolean() }))
  .strict();

export interface CampaignDTO { id: string; name: string; trigger_event: CampaignTrigger; channel: CampaignChannel; delay_hours: number; frequency_cap_days: number; public_url: string | null; active: boolean; activated_at: string | null; created_at: string; sent?: number; clicked?: number; feedback?: number; skipped?: number }
interface Row extends Omit<CampaignDTO, "activated_at" | "created_at"> { user_id: string; activated_at: string | Date | null; created_at: string | Date }
const COLS = "id, user_id, name, trigger_event, channel, delay_hours, frequency_cap_days, public_url, active, activated_at, created_at";
const toDTO = (r: Row): CampaignDTO => ({ id: r.id, name: r.name, trigger_event: r.trigger_event, channel: r.channel, delay_hours: Number(r.delay_hours), frequency_cap_days: Number(r.frequency_cap_days), public_url: r.public_url, active: Boolean(r.active), activated_at: r.activated_at ? new Date(r.activated_at).toISOString() : null, created_at: new Date(r.created_at).toISOString() });

export async function createCampaign(dataId: string, input: z.infer<typeof CampaignSchema>): Promise<CampaignDTO> {
  const url = safeHttpsUrl(input.public_url ?? null);
  if (input.active && !url && !(await getSettings(dataId)).public_review_url) throw new ReputationError("no_link", "Add the public review link first: every customer gets the same one");
  const id = randomUUID();
  await query(`INSERT INTO review_campaigns (id, user_id, name, trigger_event, channel, delay_hours, frequency_cap_days, public_url, active, activated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $9 THEN NOW() END)`, [id, dataId, input.name, input.trigger_event, input.channel, input.delay_hours, input.frequency_cap_days, url, input.active]);
  return (await getCampaign(dataId, id)) as CampaignDTO;
}
export async function getCampaign(dataId: string, id: string): Promise<CampaignDTO | null> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM review_campaigns WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return r ? toDTO(r) : null;
}
export async function updateCampaign(dataId: string, id: string, patch: z.infer<typeof CampaignPatchSchema>): Promise<CampaignDTO> {
  const cur = await getCampaign(dataId, id);
  if (!cur) throw new ReputationError("not_found", "Campaign not found", 404);
  if (patch.public_url && !safeHttpsUrl(patch.public_url)) throw new ReputationError("invalid_url", "Use a full https link");
  const m = { ...cur, ...patch };
  if (m.active && !m.public_url && !(await getSettings(dataId)).public_review_url) throw new ReputationError("no_link", "Add the public review link first: every customer gets the same one");
  await query(`UPDATE review_campaigns SET name = $3, channel = $4, delay_hours = $5, frequency_cap_days = $6, public_url = $7, activated_at = CASE WHEN $8 AND active = FALSE THEN NOW() ELSE activated_at END, active = $8, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, m.name, m.channel, m.delay_hours, m.frequency_cap_days, safeHttpsUrl(m.public_url), m.active]);
  return (await getCampaign(dataId, id)) as CampaignDTO;
}
export async function listCampaigns(dataId: string): Promise<CampaignDTO[]> {
  const rows = await query<Row>(`SELECT ${COLS} FROM review_campaigns WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [dataId]);
  const stats = await query<{ campaign_id: string; sent: string; clicked: string; feedback: string; skipped: string }>(
    `SELECT campaign_id, COUNT(sent_at) AS sent, COUNT(clicked_at) AS clicked, COUNT(feedback_at) AS feedback, SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped FROM review_requests WHERE user_id = $1 GROUP BY campaign_id`,
    [dataId]
  );
  const by = new Map(stats.map((s) => [s.campaign_id, s]));
  return rows.map((r) => ({ ...toDTO(r), sent: Number(by.get(r.id)?.sent ?? 0), clicked: Number(by.get(r.id)?.clicked ?? 0), feedback: Number(by.get(r.id)?.feedback ?? 0), skipped: Number(by.get(r.id)?.skipped ?? 0) }));
}

/* ── scheduling ──────────────────────────────────────────────────────── */

export async function scheduleRequest(c: CampaignDTO & { user_id: string }, e: { kind: string; id: string; contactId: string | null }, now: Date): Promise<boolean> {
  const r = await query<{ id: string }>(
    `INSERT INTO review_requests (id, user_id, campaign_id, contact_id, entity_kind, entity_id, channel, status, send_after) VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8) ON CONFLICT (user_id, campaign_id, entity_kind, entity_id) DO NOTHING RETURNING id`,
    [randomUUID(), c.user_id, c.id, e.contactId, e.kind, e.id, c.channel, new Date(now.getTime() + c.delay_hours * 3_600_000).toISOString()]
  );
  return r.length > 0;
}

const CURSOR = "reputation";
const ENTITY: Record<string, { kind: string; sql: string }> = {
  "job.completed": { kind: "job", sql: `SELECT contact_id FROM service_jobs WHERE id = $1 AND user_id = $2` },
  "order.fulfilled": { kind: "order", sql: `SELECT contact_id FROM orders WHERE id = $1 AND user_id = $2` },
  "invoice.paid": { kind: "invoice", sql: `SELECT contact_id FROM invoices WHERE id = $1 AND user_id = $2` },
};

async function activeCampaigns(userId: string, cache: Map<string, Array<CampaignDTO & { user_id: string }>>): Promise<Array<CampaignDTO & { user_id: string }>> {
  let list = cache.get(userId);
  if (!list) {
    list = (await query<Row>(`SELECT ${COLS} FROM review_campaigns WHERE user_id = $1 AND active = TRUE`, [userId])).map((r) => ({ ...toDTO(r), user_id: r.user_id }));
    cache.set(userId, list);
  }
  return list;
}

/** Cron: new events → queued requests, finished bookings → queued requests, then send what is due. */
export async function processReviewRequests(limit = 200, now: Date = new Date()): Promise<{ scanned: number; scheduled: number; sent: number; skipped: number }> {
  const out = { scanned: 0, scheduled: 0, sent: 0, skipped: 0 };
  if (!(await tableExists("review_requests")) || !(await tableExists("engagement_cursors"))) return out;
  const cur = await queryOne<{ name: string }>(`SELECT name FROM engagement_cursors WHERE name = $1`, [CURSOR]);
  if (!cur) await query(`INSERT INTO engagement_cursors (name, last_event_at, last_event_id, updated_at) VALUES ($1, NOW(), '', NOW()) ON CONFLICT (name) DO NOTHING`, [CURSOR]);
  else {
    const events = await query<{ id: string; user_id: string; type: string; entity_id: string; created_at: string | Date }>(
      `SELECT e.id, e.user_id, e.type, e.entity_id, e.created_at FROM events e, engagement_cursors c
        WHERE c.name = $1 AND e.type = ANY($3) AND (e.created_at > COALESCE(c.last_event_at, 'epoch'::timestamptz) OR (e.created_at = c.last_event_at AND e.id > COALESCE(c.last_event_id, '')))
        ORDER BY e.created_at ASC, e.id ASC LIMIT $2`,
      [CURSOR, Math.min(Math.max(limit, 1), 1000), Object.keys(ENTITY)]
    );
    const cache = new Map<string, Array<CampaignDTO & { user_id: string }>>();
    let last: (typeof events)[number] | undefined;
    for (const e of events) {
      out.scanned++;
      try {
        const def = ENTITY[e.type];
        const list = (await activeCampaigns(e.user_id, cache)).filter((c) => c.trigger_event === e.type);
        const contact = def && list.length > 0 ? await queryOne<{ contact_id: string | null }>(def.sql, [e.entity_id, e.user_id]).catch(() => null) : null;
        if (def) for (const c of list) if (await scheduleRequest(c, { kind: def.kind, id: e.entity_id, contactId: contact?.contact_id ?? null }, now)) out.scheduled++;
      } catch (err) {
        console.error(`[reputation] event ${e.id} failed:`, err instanceof Error ? err.message : err);
        // Tried again for an hour; after that it must not hold up the events behind it.
        if (now.getTime() - new Date(e.created_at).getTime() < 3_600_000) break;
      }
      last = e;
    }
    if (last) await query(`UPDATE engagement_cursors SET last_event_at = (SELECT created_at FROM events WHERE id = $2), last_event_id = $2, updated_at = NOW() WHERE name = $1`, [CURSOR, last.id]);
  }
  out.scheduled += await sweepVisits(limit, now);
  const d = await dispatchDueRequests(limit, now);
  return { ...out, sent: d.sent, skipped: d.skipped };
}

/** Visits that ended since the campaign was switched on (marked done, or over for two hours). */
async function sweepVisits(limit: number, now: Date): Promise<number> {
  const campaigns = await query<Row>(`SELECT ${COLS} FROM review_campaigns WHERE active = TRUE AND trigger_event = 'booking.completed' LIMIT 500`);
  let n = 0;
  for (const row of campaigns) {
    const c = { ...toDTO(row), user_id: row.user_id };
    const rows = await query<{ id: string; contact_id: string | null }>(
      `SELECT b.id, b.contact_id FROM bookings b WHERE b.user_id = $1 AND b.contact_id IS NOT NULL AND (b.status = 'completed' OR (b.status = 'confirmed' AND b.ends_at < $2)) AND b.ends_at < $5 AND b.ends_at > $3
          AND NOT EXISTS (SELECT 1 FROM review_requests q WHERE q.user_id = b.user_id AND q.campaign_id = $6 AND q.entity_kind = 'booking' AND q.entity_id = b.id)
        ORDER BY b.ends_at ASC LIMIT $4`,
      [c.user_id, new Date(now.getTime() - 2 * 3_600_000).toISOString(), c.activated_at ?? c.created_at, limit, now.toISOString(), c.id]
    );
    for (const b of rows) if (await scheduleRequest(c, { kind: "booking", id: b.id, contactId: b.contact_id }, now)) n++;
  }
  return n;
}

/* ── sending ─────────────────────────────────────────────────────────── */

interface RequestRow { id: string; user_id: string; campaign_id: string; contact_id: string | null; channel: CampaignChannel; status: string }

/** Claim the customer's slot for this cap period. Only one caller can win it. */
export async function claimCap(dataId: string, contactId: string, capDays: number, now: Date): Promise<{ won: boolean; previous: string | null }> {
  await query(`INSERT INTO review_request_caps (id, user_id, contact_id, last_sent_at) VALUES ($1,$2,$3,NULL) ON CONFLICT (user_id, contact_id) DO NOTHING`, [randomUUID(), dataId, contactId]);
  const before = await queryOne<{ last_sent_at: string | Date | null }>(`SELECT last_sent_at FROM review_request_caps WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
  const won = await withRetry(() =>
    queryOne<{ id: string }>(`UPDATE review_request_caps SET last_sent_at = $3 WHERE user_id = $1 AND contact_id = $2 AND (last_sent_at IS NULL OR last_sent_at <= $4) RETURNING id`, [dataId, contactId, now.toISOString(), new Date(now.getTime() - capDays * DAY_MS).toISOString()])
  );
  return { won: Boolean(won), previous: before?.last_sent_at ? new Date(before.last_sent_at).toISOString() : null };
}

async function dispatchOne(r: RequestRow, now: Date): Promise<"sent" | "skipped"> {
  const skip = async (reason: string): Promise<"skipped"> => {
    await query(`UPDATE review_requests SET status = 'skipped', skip_reason = $2, sent_at = NULL WHERE id = $1 AND status IN ('queued', 'sending')`, [r.id, reason]);
    return "skipped";
  };
  const c = await getCampaign(r.user_id, r.campaign_id);
  if (!c || !c.active) return skip("campaign_off");
  if (!r.contact_id) return skip("no_contact");
  if (!(safeHttpsUrl(c.public_url) ?? (await getSettings(r.user_id)).public_review_url)) return skip("no_link");
  const contact = await queryOne<{ id: string; full_name: string; email: string | null; phone: string | null }>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [r.contact_id, r.user_id]);
  if (!contact) return skip("no_contact");
  const to = (r.channel === "email" ? contact.email : contact.phone)?.trim();
  if (!to) return skip("no_address");
  const decision = await canSendMarketing(r.user_id, contact.id, r.channel);
  if (!decision.allowed) return skip(decision.reason);
  const claimed = await query<{ id: string }>(`UPDATE review_requests SET status = 'sending' WHERE id = $1 AND status = 'queued' RETURNING id`, [r.id]);
  if (claimed.length === 0) return "skipped";
  const cap = await claimCap(r.user_id, contact.id, c.frequency_cap_days, now);
  if (!cap.won) return skip("frequency_cap");
  try {
    const link = await issueShareToken(r.user_id, "review", r.id, 60);
    const [i18n, org] = await Promise.all([recipientI18n(r.user_id, { contactId: contact.id }), businessName(r.user_id)]);
    let id: string;
    if (r.channel === "email") {
      const unsub = unsubscribeContactUrl(r.user_id, contact.id, "email");
      const mail = renderEmail("reviewRequest", i18n.locale, { org, first: contact.full_name.split(/\s+/)[0] || contact.full_name, url: link.url, unsub });
      id = await enqueueNotification(r.user_id, { channel: "email", recipient: to, subject: mail.subject, body: mail.body, data: { kind: "review_request", category: "marketing", request_id: r.id, contact_id: contact.id, locale: i18n.locale, headers: { "List-Unsubscribe": `<${unsubscribeOneClickUrl(unsub)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } });
    } else {
      id = await enqueueNotification(r.user_id, { channel: "sms", recipient: to, body: renderSms("reviewRequest", i18n.locale, { org, url: link.url }), data: { kind: "review_request", category: "marketing", request_id: r.id, contact_id: contact.id, locale: i18n.locale } });
    }
    if (id.startsWith("skipped:")) throw new Error("notification skipped");
  } catch (err) {
    // Nothing went out: give the customer's slot back.
    await query(`UPDATE review_request_caps SET last_sent_at = $3 WHERE user_id = $1 AND contact_id = $2 AND last_sent_at = $4`, [r.user_id, contact.id, cap.previous, now.toISOString()]).catch(() => undefined);
    logger.warn("review request failed", { request_id: r.id, err: err instanceof Error ? err.message : String(err) });
    return skip("send_failed");
  }
  await query(`UPDATE review_requests SET status = 'sent', sent_at = $2 WHERE id = $1 AND status = 'sending'`, [r.id, now.toISOString()]);
  await emitEvent(r.user_id, { type: "review.requested", entity: "review_request", entityId: r.id, data: { campaign_id: c.id, contact_id: contact.id, channel: r.channel } });
  return "sent";
}

export async function dispatchDueRequests(limit = 100, now: Date = new Date()): Promise<{ sent: number; skipped: number }> {
  const due = await query<RequestRow>(`SELECT id, user_id, campaign_id, contact_id, channel, status FROM review_requests WHERE status = 'queued' AND send_after <= $1 ORDER BY send_after ASC LIMIT $2`, [now.toISOString(), limit]);
  const out = { sent: 0, skipped: 0 };
  for (const r of due) {
    try {
      if ((await dispatchOne(r, now)) === "sent") out.sent++;
      else out.skipped++;
    } catch (err) {
      logger.error("review request dispatch failed", { request_id: r.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}

/* ── landing page ────────────────────────────────────────────────────── */

export interface PublicReviewPage { business: string; public_url: string | null; feedback_sent: boolean }

async function request(dataId: string, id: string) {
  return queryOne<{ id: string; campaign_id: string; contact_id: string | null; feedback_at: string | Date | null; status: string }>(`SELECT id, campaign_id, contact_id, feedback_at, status FROM review_requests WHERE id = $1 AND user_id = $2 AND status NOT IN ('skipped', 'queued')`, [id, dataId]);
}

/** Same page, same link for everyone. */
export async function publicReviewPage(dataId: string, requestId: string): Promise<PublicReviewPage | null> {
  const r = await request(dataId, requestId);
  if (!r) return null;
  await query(`UPDATE review_requests SET opened_at = COALESCE(opened_at, NOW()) WHERE id = $1`, [r.id]);
  const c = await getCampaign(dataId, r.campaign_id);
  return { business: await businessName(dataId), public_url: safeHttpsUrl(c?.public_url ?? null) ?? safeHttpsUrl((await getSettings(dataId)).public_review_url), feedback_sent: Boolean(r.feedback_at) };
}

export async function recordClick(dataId: string, requestId: string): Promise<void> {
  await query(`UPDATE review_requests SET clicked_at = COALESCE(clicked_at, NOW()) WHERE id = $1 AND user_id = $2`, [requestId, dataId]);
}

/** Private message to the business: one per request, opens a ticket. It never closes off the public link. */
export async function submitFeedback(dataId: string, requestId: string, message: string): Promise<boolean> {
  const r = await request(dataId, requestId);
  if (!r) throw new ReputationError("not_found", "This link is not valid", 404);
  const claimed = await query<{ id: string }>(`UPDATE review_requests SET feedback_at = NOW() WHERE id = $1 AND user_id = $2 AND feedback_at IS NULL RETURNING id`, [requestId, dataId]);
  if (claimed.length === 0) return false;
  const id = randomUUID();
  await query(`INSERT INTO review_feedback (id, user_id, request_id, contact_id, message) VALUES ($1,$2,$3,$4,$5)`, [id, dataId, requestId, r.contact_id, message.slice(0, 4000)]);
  try {
    const contact = r.contact_id ? await queryOne<{ full_name: string; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [r.contact_id, dataId]) : null;
    const t = await createTicket(dataId, { subject: `Private feedback from ${contact?.full_name ?? "a customer"}`, body: message.slice(0, 4000), priority: "normal", source: "manual", contact_id: r.contact_id, requester_email: contact?.email ?? null, requester_name: contact?.full_name ?? null, tags: ["review", "feedback"], author_kind: "customer" });
    await query(`UPDATE review_feedback SET ticket_id = $2 WHERE id = $1`, [id, t.id]);
  } catch (err) {
    logger.error("feedback ticket failed", { feedback_id: id, err: err instanceof Error ? err.message : String(err) });
  }
  await emitEvent(dataId, { type: "review.feedback_received", entity: "review_request", entityId: requestId, data: { contact_id: r.contact_id } });
  return true;
}

export async function listFeedback(dataId: string, limit = 50): Promise<Array<{ id: string; contact_name: string | null; message: string; ticket_id: string | null; created_at: string }>> {
  const rows = await query<{ id: string; contact_name: string | null; message: string; ticket_id: string | null; created_at: string | Date }>(`SELECT f.id, c.full_name AS contact_name, f.message, f.ticket_id, f.created_at FROM review_feedback f LEFT JOIN crm_contacts c ON c.id = f.contact_id AND c.user_id = f.user_id WHERE f.user_id = $1 ORDER BY f.created_at DESC LIMIT $2`, [dataId, Math.min(Math.max(limit, 1), 200)]);
  return rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
}

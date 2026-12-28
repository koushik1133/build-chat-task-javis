import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { orgTimezone } from "@/lib/calendar/booking";
import { zonedParts } from "@/lib/calendar/slots";
import { loadTwilioCreds, sendViaTwilio, twilioConfigured } from "@/lib/messaging/twilio";
import { isTombstoned } from "@/lib/privacy/consent";
import { loadConversation, saveConversation } from "@/lib/twilio-webhook";
import { getMissedCallSettings } from "./settings";
import { DEFAULT_CLOSED_MESSAGE, DEFAULT_OPEN_MESSAGE, isOpenAt, MISSED_CALL_WINDOW_HOURS, missedVerdict, optedOutInThread, textableNumber, type MissedCallSettings } from "./types";

/**
 * Missed call text back.
 *
 *   noteInboundCall     first voice webhook: remember the call
 *   markCallHelped      the caller got a real answer
 *   handleCallStatus    the provider's final status: text once when nobody helped
 *
 * One text per caller per 12 hours is a claimed row (race safe), one per call
 * is the call's own outcome column.
 */

/** Runaway guard: no org sends more than this many of these texts in a day. */
const DAILY_CAP = 200;

export async function noteInboundCall(dataId: string, call: { sid: string; from: string; to: string }): Promise<void> {
  if (!call.sid || !call.from) return;
  await query(
    `INSERT INTO missed_calls (id, user_id, call_sid, from_number, to_number) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (call_sid) DO NOTHING`,
    [randomUUID(), dataId, call.sid.slice(0, 80), call.from.slice(0, 40), call.to.slice(0, 40)]
  );
}

export async function markCallHelped(dataId: string, sid: string): Promise<void> {
  if (!sid) return;
  await query(`UPDATE missed_calls SET helped = TRUE, updated_at = NOW() WHERE user_id = $1 AND call_sid = $2 AND helped = FALSE`, [dataId, sid.slice(0, 80)]);
}

export type MissedOutcome = "waiting" | "helped" | "texted" | "simulated" | "failed" | "duplicate" | `skipped:${string}`;

async function optedOut(dataId: string, phone: string): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `SELECT o.id FROM contact_optouts o LEFT JOIN crm_contacts c ON c.id = o.contact_id AND c.user_id = o.user_id
      WHERE o.user_id = $1 AND o.channel IN ('sms', 'all') AND (o.phone = $2 OR regexp_replace(COALESCE(o.phone, c.phone, ''), '[^0-9]', '', 'g') = $3) LIMIT 1`,
    [dataId, phone, phone.replace(/\D/g, "")]
  );
  if (row) return true;
  if (await isTombstoned(dataId, phone, "marketing_sms")) return true;
  // The latest choice on file for the contact with this number.
  const consent = await queryOne<{ status: string }>(
    `SELECT r.status FROM consent_records r JOIN crm_contacts c ON c.id = r.subject_id AND c.user_id = r.user_id
      WHERE r.user_id = $1 AND r.subject_kind = 'contact' AND r.purpose = 'marketing_sms' AND regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g') = $2 ORDER BY r.occurred_at DESC, r.created_at DESC LIMIT 1`,
    [dataId, phone.replace(/\D/g, "")]
  );
  return consent?.status === "withdrawn";
}

async function claimWindow(dataId: string, phone: string): Promise<boolean> {
  return withRetry(async () => {
    const ins = await queryOne<{ phone: string }>(`INSERT INTO missed_call_windows (user_id, phone, last_text_at) VALUES ($1, $2, NOW()) ON CONFLICT (user_id, phone) DO NOTHING RETURNING phone`, [dataId, phone]);
    if (ins) return true;
    const upd = await queryOne<{ phone: string }>(`UPDATE missed_call_windows SET last_text_at = NOW() WHERE user_id = $1 AND phone = $2 AND last_text_at <= NOW() - make_interval(hours => $3) RETURNING phone`, [dataId, phone, MISSED_CALL_WINDOW_HOURS]);
    return Boolean(upd);
  });
}

async function messageFor(dataId: string, s: MissedCallSettings, now: Date): Promise<string> {
  const p = zonedParts(now, await orgTimezone(dataId));
  let hours: Array<{ weekday: number; start_minute: number; end_minute: number }> = s.hours;
  if (hours.length === 0) {
    hours = await query<{ weekday: number; start_minute: number; end_minute: number }>(
      `SELECT r.weekday, r.start_minute, r.end_minute FROM availability_rules r WHERE r.calendar_id = (SELECT id FROM calendars WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1)`,
      [dataId]
    ).catch(() => []);
  }
  // No hours anywhere: treat it as open rather than telling callers we are closed.
  const open = hours.length === 0 || isOpenAt(hours, p.weekday, p.hour * 60 + p.minute);
  const org = await queryOne<{ name: string; company_name: string | null }>(`SELECT o.name, b.company_name FROM organizations o LEFT JOIN business_profile b ON b.user_id = o.owner_user_id WHERE o.owner_user_id = $1 LIMIT 1`, [dataId]).catch(() => null);
  const template = (open ? s.open_message : s.closed_message) || (open ? DEFAULT_OPEN_MESSAGE : DEFAULT_CLOSED_MESSAGE);
  return template.replaceAll("{business}", org?.company_name?.trim() || org?.name || "our office").slice(0, 480);
}

/** Final status of an inbound call. Never throws to the provider; every outcome is kept on the call row. */
export async function handleCallStatus(dataId: string, call: { sid: string; from: string; to: string; status: string }, now = new Date()): Promise<MissedOutcome> {
  const sid = call.sid.slice(0, 80);
  if (!sid) return "skipped:no_call";
  await noteInboundCall(dataId, call);
  const row = await queryOne<{ helped: boolean }>(`SELECT helped FROM missed_calls WHERE user_id = $1 AND call_sid = $2`, [dataId, sid]);
  if (!row) return "skipped:no_call";
  const verdict = missedVerdict(call.status, Boolean(row.helped));
  if (verdict === "waiting") return "waiting";
  // First final status wins; a repeated callback changes nothing.
  const claimed = await withRetry(() =>
    queryOne<{ id: string }>(`UPDATE missed_calls SET outcome = $3, call_status = $4, updated_at = NOW() WHERE user_id = $1 AND call_sid = $2 AND outcome IS NULL RETURNING id`, [dataId, sid, verdict === "helped" ? "helped" : "sending", call.status.slice(0, 30)])
  );
  if (!claimed) return "duplicate";
  if (verdict === "helped") return "helped";

  const finish = async (outcome: MissedOutcome, message: string | null = null, conversationId: string | null = null): Promise<MissedOutcome> => {
    await query(`UPDATE missed_calls SET outcome = $3, message = $4, conversation_id = $5, updated_at = NOW() WHERE user_id = $1 AND call_sid = $2`, [dataId, sid, outcome, message, conversationId]);
    void emitEvent(dataId, { type: "call.missed", entity: "missed_call", entityId: claimed.id, data: { from: call.from, status: call.status, outcome } });
    return outcome;
  };

  try {
    const settings = await getMissedCallSettings(dataId);
    if (!settings.enabled) return await finish("skipped:off");
    const phone = textableNumber(call.from);
    if (!phone) return await finish("skipped:number");
    if (phone === textableNumber(call.to)) return await finish("skipped:number");
    const conv = await loadConversation(dataId, phone, "sms");
    if (optedOutInThread(conv.messages) || (await optedOut(dataId, phone))) return await finish("skipped:opted_out");
    const today = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM missed_calls WHERE user_id = $1 AND outcome IN ('texted', 'simulated') AND created_at > NOW() - INTERVAL '1 day'`, [dataId]);
    if (Number(today?.n ?? 0) >= DAILY_CAP) return await finish("skipped:daily_limit");
    if (!(await claimWindow(dataId, phone))) return await finish("skipped:recent");

    const text = await messageFor(dataId, settings, now);
    const creds = await loadTwilioCreds(dataId);
    let simulated = true;
    if (twilioConfigured(creds)) {
      try {
        await sendViaTwilio(creds, "sms", phone, text);
        simulated = false;
      } catch (err) {
        console.error("[missed-call] text not sent:", err instanceof Error ? err.message : err);
        // Nothing reached the caller, so their next missed call may try again.
        await query(`DELETE FROM missed_call_windows WHERE user_id = $1 AND phone = $2`, [dataId, phone]);
        return await finish("failed", text);
      }
    }
    const saved = await saveConversation(dataId, phone, "sms", conv.id, [...conv.messages, { role: "assistant", content: text, ts: now.toISOString(), intent: "missed_call", ...(simulated ? { simulated: true } : {}) }]);
    void emitEvent(dataId, { type: "message.sent", entity: "messaging_conversation", entityId: saved.id, data: { channel: "sms", to: phone, simulated, reason: "missed_call" } });
    return await finish(simulated ? "simulated" : "texted", text, saved.id);
  } catch (err) {
    console.error("[missed-call] failed:", err);
    return finish("failed");
  }
}

export interface MissedCallRow {
  id: string;
  from_number: string;
  call_status: string | null;
  outcome: string | null;
  message: string | null;
  created_at: string;
}

export async function listMissedCalls(dataId: string, limit = 50): Promise<MissedCallRow[]> {
  const rows = await query<MissedCallRow & { created_at: string | Date }>(`SELECT id, from_number, call_status, outcome, message, created_at FROM missed_calls WHERE user_id = $1 AND outcome IS NOT NULL AND outcome <> 'helped' ORDER BY created_at DESC LIMIT $2`, [dataId, Math.min(Math.max(limit, 1), 200)]);
  return rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
}

/** Background: drop call rows after 90 days and text windows once they no longer matter. */
export async function pruneMissedCalls(): Promise<number> {
  const { deleteInBatches } = await import("@/lib/db/batch");
  const a = await deleteInBatches("missed_calls", "created_at < NOW() - INTERVAL '90 days'", []);
  await query(`DELETE FROM missed_call_windows WHERE (user_id, phone) IN (SELECT user_id, phone FROM missed_call_windows WHERE last_text_at < NOW() - INTERVAL '2 days' LIMIT 1000)`);
  return a;
}

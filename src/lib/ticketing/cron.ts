import { query } from "@/lib/dsql";
import { deleteInBatches } from "@/lib/db/batch";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { emailText } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { ticketMail, ticketWhen, ticketWhere } from "./messages";
import { tableExists } from "@/lib/table-exists";
import { convertHold, dueHolds, releaseHold } from "./holds";
import { completeEvent } from "./lifecycle";
import { EVENT_COLS, toEventDTO, type EventRow } from "./store";

/**
 * Ticketing cron (call from /api/cron/agents every tick, ~1–5 min):
 *  1. expire holds past their window — unpaid orders behind them are cancelled
 *     (invoice voided) and the seats go back on sale;
 *  2. 24 h reminders to every ticket holder (once per event);
 *  3. events whose end has passed become `completed`, and the post-event
 *     survey (the event's engagement survey) is scheduled for attendees.
 * Each step is claimed with a conditional UPDATE so overlapping ticks never double-send.
 */

export interface TicketingSweepResult {
  holds_expired: number;
  orders_cancelled: number;
  reminders: number;
  completed: number;
  surveys: number;
}

export async function runTicketingSweep(now: Date = new Date(), opts: { budgetMs?: number } = {}): Promise<TicketingSweepResult> {
  const out: TicketingSweepResult = { holds_expired: 0, orders_cancelled: 0, reminders: 0, completed: 0, surveys: 0 };
  if (!(await tableExists("ticket_holds"))) return out;
  const deadline = Date.now() + (opts.budgetMs ?? 20_000);

  // 1. Expired holds.
  for (const h of await dueHolds(200, now)) {
    if (Date.now() > deadline) break;
    try {
      if (h.status === "ordered" && h.order_id) {
        const { cancelOrder, getOrder } = await import("@/lib/storefront/orders");
        const o = await getOrder(h.user_id, h.order_id);
        if (o && o.status !== "pending_payment") {
          // Paid (or otherwise settled) in the meantime: the paid hook converts it; never release seats of a sale.
          if (o.status === "paid" || o.status === "fulfilled") {
            await convertHold(h.user_id, h.id);
            continue;
          }
        } else if (o) {
          await cancelOrder(h.user_id, o.id, { reason: "Ticket reservation expired" });
          out.orders_cancelled++;
        }
      }
      if (await releaseHold(h.user_id, h.id, "expired", [h.status])) out.holds_expired++;
    } catch (err) {
      console.error(`[ticketing] hold ${h.id} expiry failed:`, err);
    }
  }

  // Caps only matter while a reservation is open; the per-client rows go after two days.
  await deleteInBatches("ticket_hold_clients", "touched_at < $1", [new Date(now.getTime() - 2 * 86_400_000).toISOString()], 500).catch(() => 0);

  // 2. Reminders for events starting within 24 hours.
  const soon = await query<EventRow>(
    `SELECT ${EVENT_COLS} FROM ticketed_events WHERE status = 'published' AND reminder_sent_at IS NULL AND starts_at > $1 AND starts_at <= $2 ORDER BY starts_at ASC LIMIT 50`,
    [now.toISOString(), new Date(now.getTime() + 24 * 3_600_000).toISOString()]
  );
  for (const row of soon) {
    if (Date.now() > deadline) break;
    const claimed = await query<{ id: string }>(`UPDATE ticketed_events SET reminder_sent_at = NOW() WHERE id = $1 AND reminder_sent_at IS NULL RETURNING id`, [row.id]);
    if (claimed.length === 0) continue;
    const e = toEventDTO(row);
    const holders = await query<{ holder_email: string; holder_name: string }>(`SELECT DISTINCT holder_email, holder_name FROM event_tickets WHERE user_id = $1 AND event_id = $2 AND status = 'valid' LIMIT 5000`, [row.user_id, row.id]);
    const seen = new Set<string>();
    for (const h of holders) {
      if (seen.has(h.holder_email)) continue;
      seen.add(h.holder_email);
      const i18n = await getRecipientI18n(row.user_id, { email: h.holder_email });
      const mail = ticketMail(i18n, "ticketReminder", {
        name: h.holder_name,
        event: e.title,
        when: ticketWhen(i18n, e),
        where: ticketWhere(i18n, e),
        mapLine: e.map_url ? emailText("email.ticketReminder.mapLine", i18n.locale, { url: e.map_url }) : "",
        onlineLine: e.location_kind !== "venue" ? emailText("email.ticketReminder.onlineLine", i18n.locale) : "",
        from: e.organiser_name ?? "",
      });
      await enqueueNotification(row.user_id, {
        channel: "email",
        recipient: h.holder_email,
        subject: mail.subject,
        body: mail.body,
        data: { kind: "event_reminder", category: "orders", event_id: e.id },
      }).then(() => out.reminders++).catch((err) => console.error("[ticketing] reminder failed:", err));
    }
  }

  // 3. Completion + post-event survey.
  const ended = await query<EventRow>(`SELECT ${EVENT_COLS} FROM ticketed_events WHERE status = 'published' AND ends_at < $1 ORDER BY ends_at ASC LIMIT 50`, [now.toISOString()]);
  for (const row of ended) {
    if (Date.now() > deadline) break;
    if (await completeEvent(row.user_id, row.id)) out.completed++;
  }
  const surveyDue = await query<EventRow>(`SELECT ${EVENT_COLS} FROM ticketed_events WHERE status = 'completed' AND survey_id IS NOT NULL AND survey_sent_at IS NULL AND ends_at < $1 ORDER BY ends_at ASC LIMIT 20`, [now.toISOString()]);
  for (const row of surveyDue) {
    if (Date.now() > deadline) break;
    const claimed = await query<{ id: string }>(`UPDATE ticketed_events SET survey_sent_at = NOW() WHERE id = $1 AND survey_sent_at IS NULL RETURNING id`, [row.id]);
    if (claimed.length === 0 || !row.survey_id) continue;
    out.surveys += await schedulePostEventSurvey(row.user_id, row.id, row.survey_id, now);
  }
  return out;
}

/** One survey request per attendee contact (checked-in and no-show holders alike). */
export async function schedulePostEventSurvey(dataId: string, eventId: string, surveyId: string, now: Date = new Date()): Promise<number> {
  if (!(await tableExists("survey_requests"))) return 0;
  const { getSurvey, scheduleSurveyRequest } = await import("@/lib/engagement/surveys");
  const survey = await getSurvey(dataId, surveyId);
  if (!survey || !survey.active) return 0;
  const people = await query<{ id: string; contact_id: string | null }>(
    `SELECT MIN(id) AS id, contact_id FROM event_tickets WHERE user_id = $1 AND event_id = $2 AND status IN ('checked_in', 'valid') AND contact_id IS NOT NULL GROUP BY contact_id LIMIT 5000`,
    [dataId, eventId]
  );
  let n = 0;
  for (const p of people) {
    const r = await scheduleSurveyRequest(dataId, survey, { kind: "event_ticket", id: p.id, contactId: p.contact_id }, now).catch(() => null);
    if (r?.created) n++;
  }
  return n;
}

import { query, transaction, withRetry, isUndefinedColumn } from "@/lib/dsql";
import { emailText, renderEmail, renderSms } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { logger } from "@/lib/log/logger";
import { businessName } from "@/lib/money/quotes";
import { optedOutOf } from "@/lib/notifications/optouts";
import { enqueueNotification, type EnqueueInput } from "@/lib/notifications/outbox";
import { whenFor } from "./booking";

/**
 * Appointment reminders, the day before. Transactional, so no marketing consent is needed, but an opt-out is respected.
 * The booking is stamped with the start time it was reminded of in the same transaction that writes the message, so a
 * retry or a second worker never sends twice, nothing is lost in between, and a moved booking is reminded again.
 */

export const BOOKING_REMINDER_HOURS = 24;

interface DueRow {
  id: string;
  user_id: string;
  contact_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  starts_at: string | Date;
  starts_key: string;
  timezone: string | null;
  type_name: string | null;
}

/** Cron hook. Soonest first; a row leaves the queue once it is stamped, also when nothing may be sent to it. */
export async function remindUpcomingBookings(now = new Date(), limit = 200): Promise<{ scanned: number; reminded: number; failed: number }> {
  const out = { scanned: 0, reminded: 0, failed: 0 };
  let due: DueRow[];
  try {
    due = await query<DueRow>(
      // Booked within the window: the confirmation is the reminder. A visit with a field job is reminded by the job.
      `SELECT b.id, b.user_id, b.contact_id, b.name, b.email, b.phone, b.starts_at, b.starts_at::text AS starts_key, c.timezone, t.name AS type_name
         FROM bookings b LEFT JOIN calendars c ON c.id = b.calendar_id AND c.user_id = b.user_id LEFT JOIN booking_types t ON t.id = b.booking_type_id AND t.user_id = b.user_id
        WHERE b.status = 'confirmed' AND b.starts_at > $1 AND b.starts_at <= $2 AND b.reminded_for IS DISTINCT FROM b.starts_at
          AND b.created_at <= b.starts_at - INTERVAL '${BOOKING_REMINDER_HOURS} hours' AND (b.email IS NOT NULL OR b.phone IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM service_jobs j WHERE j.user_id = b.user_id AND j.booking_id = b.id AND j.status NOT IN ('cancelled', 'unscheduled'))
        ORDER BY b.starts_at ASC, b.id ASC LIMIT $3`,
      [now.toISOString(), new Date(now.getTime() + BOOKING_REMINDER_HOURS * 3_600_000).toISOString(), Math.min(Math.max(limit, 1), 500)]
    );
  } catch (err) {
    if (isUndefinedColumn(err)) return out;
    throw err;
  }
  for (const b of due) {
    out.scanned++;
    try {
      const message = await compose(b);
      let sent = false;
      await withRetry(() =>
        transaction(async (client) => {
          sent = false;
          const claimed = await client.query(`UPDATE bookings SET reminded_for = starts_at WHERE id = $1 AND user_id = $2 AND status = 'confirmed' AND starts_at = $3::timestamptz AND reminded_for IS DISTINCT FROM starts_at RETURNING id`, [b.id, b.user_id, b.starts_key]);
          if ((claimed.rowCount ?? 0) === 0 || !message) return;
          await enqueueNotification(b.user_id, message, (sql, params) => client.query(sql, params));
          sent = true;
        })
      );
      if (sent) out.reminded++;
    } catch (err) {
      out.failed++;
      logger.error("booking reminder failed", { booking_id: b.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}

/** Email when there is an address that still takes mail, otherwise a text. Null when the person wants neither. */
async function compose(b: DueRow): Promise<EnqueueInput | null> {
  const who = { contactId: b.contact_id, email: b.email, phone: b.phone };
  const channel = b.email && !(await optedOutOf(b.user_id, "email", who)) ? "email" : b.phone && !(await optedOutOf(b.user_id, "sms", who)) ? "sms" : null;
  if (!channel) return null;
  const [i18n, from] = await Promise.all([getRecipientI18n(b.user_id, { contactId: b.contact_id, email: b.email }), businessName(b.user_id)]);
  const vars = {
    name: b.name,
    label: b.type_name ?? emailText("email.bookingRescheduled.defaultLabel", i18n.locale),
    when: whenFor(new Date(b.starts_at).toISOString(), b.timezone ?? "UTC", i18n),
    from,
  };
  const data = { bookingId: b.id, kind: "booking.reminder", locale: i18n.locale };
  if (channel === "sms") return { channel, recipient: b.phone as string, body: renderSms("bookingReminder", i18n.locale, vars), data };
  return { channel, recipient: b.email as string, ...pick(renderEmail("bookingReminder", i18n.locale, vars)), data };
}

const pick = (m: { subject: string; body: string }) => ({ subject: m.subject, body: m.body });

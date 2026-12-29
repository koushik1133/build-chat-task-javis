import { isUndefinedColumn, query } from "@/lib/dsql";
import { DUE_BACK_WINDOW_DAYS, daysOverdue, isDueBack, type DueBackPerson } from "./due-back-pure";

/**
 * Customers who have not booked again. For each customer and booking type that has a usual gap set
 * (`booking_types.rebook_after_days`), the latest visit that took place decides; anybody with a later or upcoming
 * booking of that type is left out. Nothing here sends by itself: staff pick who to write to. Classes are not covered,
 * because their seats are not bookings.
 */

interface Row {
  id: string;
  contact_id: string;
  booking_type_id: string;
  starts_at: string | Date;
  rebook_reminded_at: string | Date | null;
  full_name: string;
  email: string | null;
  phone: string | null;
  service: string;
  slug: string;
  active: boolean;
  rebook_after_days: number | string;
  timezone: string | null;
}

export interface DueBackVisit extends DueBackPerson {
  slug: string;
}

const LIST_LIMIT = 500;
const iso = (v: string | Date): string => new Date(v).toISOString();

/** Who is due back, most recently due first (they are the likeliest to return). Empty on a database that does not have the setting yet. */
export async function listDueBack(dataId: string, opts: { now?: Date; bookingIds?: readonly string[]; unaskedOnly?: boolean } = {}): Promise<DueBackVisit[]> {
  const now = opts.now ?? new Date();
  const params: unknown[] = [dataId, now.toISOString(), DUE_BACK_WINDOW_DAYS + 1];
  let extra = "";
  if (opts.bookingIds) {
    if (opts.bookingIds.length === 0) return [];
    params.push([...opts.bookingIds]);
    extra += ` AND b.id = ANY($${params.length}::text[])`;
  }
  if (opts.unaskedOnly) extra += ` AND b.rebook_reminded_at IS NULL`;
  let rows: Row[];
  try {
    // Many visits are never marked done, so a confirmed booking whose time has passed counts as a visit too. The day
    // limits here are a day too wide on purpose: the exact calendar day is settled below in the calendar's time zone.
    rows = await query<Row>(
      `SELECT b.id, b.contact_id, b.booking_type_id, b.starts_at, b.rebook_reminded_at, p.full_name, p.email, p.phone,
              t.name AS service, t.slug, t.active, t.rebook_after_days, c.timezone
         FROM bookings b
         JOIN booking_types t ON t.id = b.booking_type_id AND t.user_id = b.user_id
         JOIN crm_contacts p ON p.id = b.contact_id AND p.user_id = b.user_id AND p.deleted_at IS NULL
         LEFT JOIN calendars c ON c.id = b.calendar_id AND c.user_id = b.user_id
        WHERE b.user_id = $1 AND t.rebook_after_days > 0 AND b.status IN ('confirmed', 'completed') AND b.ends_at <= $2::timestamptz
          AND b.starts_at <= $2::timestamptz - ((t.rebook_after_days - 1) * INTERVAL '1 day')
          AND b.starts_at >= $2::timestamptz - ((t.rebook_after_days + $3::int) * INTERVAL '1 day')
          AND NOT EXISTS (
            SELECT 1 FROM bookings l
             WHERE l.user_id = b.user_id AND l.contact_id = b.contact_id AND l.booking_type_id = b.booking_type_id
               AND l.status IN ('confirmed', 'completed') AND (l.starts_at > b.starts_at OR (l.starts_at = b.starts_at AND l.id > b.id)))${extra}
        ORDER BY b.starts_at DESC, b.id ASC LIMIT ${LIST_LIMIT}`,
      params
    );
  } catch (err) {
    if (isUndefinedColumn(err)) return [];
    throw err;
  }
  return rows
    .map((r) => ({
      booking_id: r.id,
      contact_id: r.contact_id,
      name: r.full_name,
      email: r.email?.trim() || null,
      phone: r.phone?.trim() || null,
      booking_type_id: r.booking_type_id,
      service: r.service,
      slug: r.slug,
      last_visit: iso(r.starts_at),
      days_overdue: daysOverdue(iso(r.starts_at), Number(r.rebook_after_days), now, r.timezone ?? "UTC"),
      asked_at: r.rebook_reminded_at ? iso(r.rebook_reminded_at) : null,
      bookable: Boolean(r.active),
    }))
    .filter((r) => isDueBack(r.days_overdue))
    .sort((a, b) => a.days_overdue - b.days_overdue || a.name.localeCompare(b.name));
}

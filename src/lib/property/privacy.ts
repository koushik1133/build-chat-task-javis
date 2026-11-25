import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";

/** Property data in subject exports and erasure. Leases, charges, stays and hire stay as accounting records without the person's details. */

const match = (email: string): string => `user_id = $1 AND (($2::text IS NOT NULL AND contact_id = $2) OR ($3::text IS NOT NULL AND lower(${email}) = $3))`;

export async function exportPropertySubject(dataId: string, contactId: string | null, email: string | null): Promise<Record<string, unknown>> {
  if (!(await tableExists("prop_stays"))) return {};
  const p = [dataId, contactId, email];
  const [applications, stays, guests, hire, leases] = await Promise.all([
    query(`SELECT id, kind, status, full_name, email, phone, message, move_in_date::text AS move_in_date, household_size, employment, income_minor, consent_text, consent_at, decision_reason, created_at FROM prop_applications WHERE ${match("email")} LIMIT 200`, p),
    query(`SELECT id, code, status, guest_name, guest_email, guest_phone, guests, check_in::text AS check_in, check_out::text AS check_out, currency, total_minor, notes, created_at FROM prop_stays WHERE ${match("guest_email")} LIMIT 500`, p),
    query(`SELECT g.stay_id, g.full_name, g.nationality, g.date_of_birth::text AS date_of_birth, g.document_type, g.document_last4 FROM prop_stay_guests g JOIN prop_stays s ON s.id = g.stay_id AND s.user_id = g.user_id WHERE g.user_id = $1 AND (($2::text IS NOT NULL AND s.contact_id = $2) OR ($3::text IS NOT NULL AND lower(s.guest_email) = $3)) LIMIT 1000`, p),
    query(`SELECT id, number, status, customer_name, customer_email, customer_phone, starts_at, ends_at, currency, total_minor, created_at FROM hire_bookings WHERE ${match("customer_email")} LIMIT 500`, p),
    contactId ? query(`SELECT id, number, status, start_date::text AS start_date, end_date::text AS end_date, rent_minor, currency, created_at FROM prop_leases WHERE user_id = $1 AND contact_id = $2 LIMIT 100`, [dataId, contactId]) : Promise.resolve([]),
  ]);
  return { applications, leases, stays, stay_guests: guests, hire_bookings: hire };
}

/** Any failure propagates, so an erasure is never reported as done when it is not. */
export async function erasePropertySubject(dataId: string, contactId: string | null, email: string | null, label: string): Promise<Record<string, number>> {
  if (!(await tableExists("prop_stays"))) return {};
  const p = [dataId, contactId, email];
  const n = async (sql: string, params: unknown[]): Promise<number> => (await query(`${sql} RETURNING id`, params)).length;
  const guests = await n(`DELETE FROM prop_stay_guests WHERE user_id = $1 AND stay_id IN (SELECT id FROM prop_stays WHERE ${match("guest_email")})`, p);
  // `contact_id` stays: the applicant's documents are found through it and erased after this.
  const applications = await n(`UPDATE prop_applications SET full_name = $4, email = '', phone = NULL, message = NULL, employment = NULL, income_minor = NULL, household_size = NULL, updated_at = NOW() WHERE ${match("email")}`, [...p, label]);
  const stays = await n(`UPDATE prop_stays SET guest_name = $4, guest_email = '', guest_phone = NULL, notes = NULL, updated_at = NOW() WHERE ${match("guest_email")}`, [...p, label]);
  const hire = await n(`UPDATE hire_bookings SET customer_name = $4, customer_email = NULL, customer_phone = NULL, notes = NULL, updated_at = NOW() WHERE ${match("customer_email")}`, [...p, label]);
  const repairs = contactId ? await n(`UPDATE prop_maintenance SET description = NULL, updated_at = NOW() WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]) : 0;
  return { prop_stay_guests: guests, prop_applications: applications, prop_stays: stays, hire_bookings: hire, prop_maintenance: repairs };
}

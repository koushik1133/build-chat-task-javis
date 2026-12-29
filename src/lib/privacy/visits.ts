import { isUndefinedColumn, query } from "@/lib/dsql";
import { runBatchedStatement } from "@/lib/db/batch";
import { tableExists } from "@/lib/table-exists";

/**
 * Seats, waitlists, tickets, shop orders and the small public records around them, in subject exports and erasure.
 * Rows that count something (seats, covers, takings) stay without the person; the rest goes.
 */

const match = (email = "email"): string => `user_id = $1 AND (($2::text IS NOT NULL AND contact_id = $2) OR ($3::text IS NOT NULL AND lower(${email}) = $3))`;

async function rows(table: string, sql: string, params: unknown[]): Promise<Array<Record<string, unknown>>> {
  return (await tableExists(table)) ? query(sql, params) : [];
}

export async function exportVisitsSubject(dataId: string, contactId: string | null, email: string | null): Promise<Record<string, unknown>> {
  const p = [dataId, contactId, email];
  const [classes, waitlist, tickets, orders, enrolments] = await Promise.all([
    rows("class_bookings", `SELECT id, name, email, phone, status, source, checked_in_at, created_at FROM class_bookings WHERE ${match()} ORDER BY created_at DESC LIMIT 500`, p),
    rows("waitlist_entries", `SELECT id, name, email, phone, status, window_from, window_to, created_at FROM waitlist_entries WHERE ${match()} ORDER BY created_at DESC LIMIT 500`, p),
    rows("event_tickets", `SELECT id, code, holder_name, holder_email, answers, status, price_minor, currency, created_at FROM event_tickets WHERE ${match("holder_email")} ORDER BY created_at DESC LIMIT 500`, p),
    rows("orders", `SELECT id, number, status, customer_name, customer_email, customer_phone, shipping_address, total_minor, currency, created_at FROM orders WHERE ${match("customer_email")} ORDER BY created_at DESC LIMIT 500`, p),
    rows("class_enrolments", `SELECT id, name, email, phone, status, from_at, to_at, note, created_at FROM class_enrolments WHERE ${match()} ORDER BY created_at DESC LIMIT 500`, p),
  ]);
  return { class_bookings: classes, waitlist_entries: waitlist, event_tickets: tickets, orders, class_enrolments: enrolments };
}

/** Any failure propagates, so an erasure is never reported as done when it is not. */
export async function eraseVisitsSubject(dataId: string, contactId: string | null, email: string | null, phone: string | null, label: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const run = async (table: string, sql: string, params: unknown[], key = table) => {
    if (!(await tableExists(table))) return;
    out[key] = (await runBatchedStatement(sql, params)) ?? (await query(`${sql} RETURNING id`, params)).length;
  };
  const p = [dataId, contactId, email];
  // The person's ways in (cancel links, offers, unconfirmed requests) go with the details.
  await run("class_bookings", `UPDATE class_bookings SET name = $4, email = NULL, phone = NULL, contact_id = NULL, cancel_token_hash = NULL, updated_at = NOW() WHERE ${match()}`, [...p, label]);
  // Ended as well as anonymised, so the daily seating does not book them into more sessions.
  await run("class_enrolments", `UPDATE class_enrolments SET name = $4, email = NULL, phone = NULL, note = NULL, contact_id = '', status = 'ended', ended_at = COALESCE(ended_at, NOW()), updated_at = NOW() WHERE ${match()}`, [...p, label]);
  await run("waitlist_entries", `DELETE FROM waitlist_entries WHERE ${match()}`, p);
  await run("event_tickets", `UPDATE event_tickets SET holder_name = $4, holder_email = '', answers = NULL, contact_id = NULL, updated_at = NOW() WHERE ${match("holder_email")}`, [...p, label]);
  if (await tableExists("shipments")) await run("shipments", `UPDATE shipments SET to_address = NULL, updated_at = NOW() WHERE user_id = $1 AND order_id IN (SELECT id FROM orders WHERE ${match("customer_email")})`, p);
  // The hashed network address goes first, while the order can still be matched. Before that column exists there is none.
  await run("orders", `UPDATE orders SET client_key = NULL WHERE ${match("customer_email")}`, p, "orders_client_key").catch((err) => {
    if (!isUndefinedColumn(err)) throw err;
  });
  await run("orders", `UPDATE orders SET customer_name = $4, customer_email = '', customer_phone = NULL, shipping_address = NULL, notes = NULL, updated_at = NOW() WHERE ${match("customer_email")}`, [...p, label]);
  if (email) {
    await run("class_confirmations", `DELETE FROM class_confirmations WHERE user_id = $1 AND lower(email) = $2`, [dataId, email]);
    await run("ticket_holds", `UPDATE ticket_holds SET buyer_email = NULL, updated_at = NOW() WHERE user_id = $1 AND lower(buyer_email) = $2`, [dataId, email]);
    await run("ticket_transfers", `UPDATE ticket_transfers SET from_name = NULL, from_email = NULL WHERE user_id = $1 AND lower(from_email) = $2`, [dataId, email], "ticket_transfers_from");
    await run("ticket_transfers", `UPDATE ticket_transfers SET to_name = $3, to_email = '' WHERE user_id = $1 AND lower(to_email) = $2`, [dataId, email, label], "ticket_transfers_to");
    await run("carts", `UPDATE carts SET email = NULL, updated_at = NOW() WHERE user_id = $1 AND lower(email) = $2`, [dataId, email]);
  }
  if (contactId) {
    await run("campaign_recipients", `UPDATE campaign_recipients SET email = NULL, phone = NULL WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
    await run("portal_messages", `DELETE FROM portal_messages WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
    await run("survey_responses", `UPDATE survey_responses SET contact_id = NULL, comment = NULL, public = FALSE WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
    await run("service_jobs", `UPDATE service_jobs SET site_address = NULL, lat = NULL, lng = NULL, customer_signature = NULL, contact_id = NULL, updated_at = NOW() WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
    await run("prop_inspections", `UPDATE prop_inspections SET tenant_signature = NULL, updated_at = NOW() WHERE user_id = $1 AND lease_id IN (SELECT id FROM prop_leases WHERE user_id = $1 AND contact_id = $2)`, [dataId, contactId]);
  }
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length >= 6) await run("rest_waitlist", `UPDATE rest_waitlist SET name = $3, phone = NULL, note = NULL, updated_at = NOW() WHERE user_id = $1 AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = $2`, [dataId, digits, label]);
  return out;
}

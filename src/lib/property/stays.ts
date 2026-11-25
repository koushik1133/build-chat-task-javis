import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { createCreditNote, refundPayment } from "@/lib/money/credit-notes";
import { createPayLink, getInvoice, listPayments, recomputeInvoiceStatus } from "@/lib/money/invoices";
import { canTakePayments } from "@/lib/payments/resolve";
import type { LineItem } from "@/lib/money/items";
import { getBillingSettings } from "@/lib/money/settings";
import { resolveDocumentTotals } from "@/lib/money/tax-rates";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { appOrigin, issueShareToken, resolveShareToken, revokeShareTokens } from "@/lib/share-tokens";
import { issueInvoice, voidUnpaid } from "./billing";
import { isUniqueViolation, notFound, PropertyError } from "./errors";
import { assertUnitFree, claimUnit } from "./occupancy";
import { addDays, daysBetween, nightsOf, quoteStay, refundShareBp, todayIn, ymd, type BlockInput, type CancellationPolicy, type GuestRegister, type HousekeepingPatch, type PublicStay, type RateRule, type RateRuleInput, type StaffStay, type StayActionInput, type StayQuote, type StayStatus } from "./pure";
import { assertStaff, iso, isoOrNull, matchOrCreateContact, orgFor, parseJson, requireUnit, type Ts, type UnitDTO } from "./store";

/**
 * Nightly stays. Booking holds the nights for `HOLD_MINUTES` while the guest pays; payment (through the
 * ordinary invoice pipeline) confirms, an unpaid hold expires and frees them. Money that arrives after
 * the hold expired re-takes the nights if they are still free and is refunded otherwise.
 */

export const HOLD_MINUTES = 30;

export interface StayDTO {
  id: string;
  code: string;
  property_id: string;
  property_name: string;
  unit_id: string;
  unit_name: string;
  contact_id: string | null;
  status: StayStatus;
  source: string;
  guest_name: string;
  guest_email: string;
  guest_phone: string | null;
  guests: number;
  check_in: string;
  check_out: string;
  nights: number;
  quote: StayQuote | null;
  currency: string;
  total_minor: number;
  invoice_id: string | null;
  invoice_status: string | null;
  policy: CancellationPolicy;
  notes: string | null;
  hold_expires_at: string | null;
  confirmed_at: string | null;
  checked_in_at: string | null;
  checked_out_at: string | null;
  cancelled_at: string | null;
  refund_minor: number;
  refund_status: string | null;
  created_at: string;
  updated_at: string;
}
type Row = Omit<StayDTO, "status" | "quote" | "total_minor" | "refund_minor" | "hold_expires_at" | "confirmed_at" | "checked_in_at" | "checked_out_at" | "cancelled_at" | "created_at" | "updated_at" | "policy"> & {
  status: string; quote: string | null; total_minor: string; refund_minor: string; policy: string; hold_expires_at: Ts | null; confirmed_at: Ts | null; checked_in_at: Ts | null; checked_out_at: Ts | null; cancelled_at: Ts | null; created_at: Ts; updated_at: Ts;
};
const SELECT = `SELECT s.id, s.code, s.property_id, p.name AS property_name, s.unit_id, u.name AS unit_name, s.contact_id, s.status, s.source, s.guest_name, s.guest_email, s.guest_phone, s.guests, s.check_in::text AS check_in, s.check_out::text AS check_out, s.nights, s.quote,
  s.currency, s.total_minor, s.invoice_id, i.status AS invoice_status, s.policy, s.notes, s.hold_expires_at, s.confirmed_at, s.checked_in_at, s.checked_out_at, s.cancelled_at, s.refund_minor, s.refund_status, s.created_at, s.updated_at
  FROM prop_stays s JOIN prop_units u ON u.id = s.unit_id AND u.user_id = s.user_id JOIN prop_properties p ON p.id = s.property_id AND p.user_id = s.user_id LEFT JOIN invoices i ON i.id = s.invoice_id AND i.user_id = s.user_id`;
function toStay(r: Row): StayDTO {
  return {
    ...r, status: r.status as StayStatus, guests: Number(r.guests), nights: Number(r.nights), quote: r.quote ? parseJson<StayQuote | Record<string, never>>(r.quote, {}) as StayQuote : null, total_minor: Number(r.total_minor), refund_minor: Number(r.refund_minor), policy: r.policy as CancellationPolicy,
    hold_expires_at: isoOrNull(r.hold_expires_at), confirmed_at: isoOrNull(r.confirmed_at), checked_in_at: isoOrNull(r.checked_in_at), checked_out_at: isoOrNull(r.checked_out_at), cancelled_at: isoOrNull(r.cancelled_at), created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export async function listStays(dataId: string, opts: { status?: string | null; unitId?: string | null; from?: string | null; to?: string | null; cursor?: Cursor | null; limit?: number; upcoming?: boolean } = {}): Promise<StayDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${SELECT} WHERE s.user_id = $1`;
  if (opts.status) { params.push(opts.status); sql += ` AND s.status = $${params.length}`; }
  if (opts.unitId) { params.push(opts.unitId); sql += ` AND s.unit_id = $${params.length}`; }
  if (opts.from) { params.push(opts.from); sql += ` AND s.check_out > $${params.length}::date`; }
  if (opts.to) { params.push(opts.to); sql += ` AND s.check_in < $${params.length}::date`; }
  sql += keysetClause(opts.cursor ?? null, params, { alias: "s." });
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<Row>(`${sql} ORDER BY ${opts.upcoming ? "s.check_in ASC, s.id ASC" : keysetOrder("s.")} LIMIT $${params.length}`, params)).map(toStay);
}
export async function getStay(dataId: string, id: string): Promise<StayDTO | null> {
  const r = await queryOne<Row>(`${SELECT} WHERE s.user_id = $1 AND s.id = $2`, [dataId, id]);
  return r ? toStay(r) : null;
}
async function need(dataId: string, id: string): Promise<StayDTO> {
  const s = await getStay(dataId, id);
  if (!s) throw notFound("Stay");
  return s;
}
/** Guest link → stay. */
export async function stayByToken(token: string): Promise<{ dataId: string; stay: StayDTO } | null> {
  const share = await resolveShareToken("stay", token);
  if (!share) return null;
  const stay = await getStay(share.user_id, share.entity_id);
  return stay ? { dataId: share.user_id, stay } : null;
}

/* ─── rates and quotes ──────────────────────────────────────────────────── */

export interface RateRuleDTO extends RateRule {
  id: string;
  unit_id: string;
  name: string;
}
export async function listRateRules(dataId: string, unitId: string): Promise<RateRuleDTO[]> {
  const rows = await query<{ id: string; unit_id: string; name: string; starts_on: string; ends_on: string; nightly_minor: string; weekend_minor: string | null; min_nights: number | null }>(
    `SELECT id, unit_id, name, starts_on::text AS starts_on, ends_on::text AS ends_on, nightly_minor, weekend_minor, min_nights FROM prop_rate_rules WHERE user_id = $1 AND unit_id = $2 ORDER BY starts_on ASC LIMIT 200`,
    [dataId, unitId]
  );
  return rows.map((r) => ({ ...r, nightly_minor: Number(r.nightly_minor), weekend_minor: r.weekend_minor === null ? null : Number(r.weekend_minor), min_nights: r.min_nights === null ? null : Number(r.min_nights) }));
}
export async function createRateRule(dataId: string, input: z.infer<typeof RateRuleInput>): Promise<RateRuleDTO> {
  await requireUnit(dataId, input.unit_id);
  const id = randomUUID();
  await query(`INSERT INTO prop_rate_rules (id, user_id, unit_id, name, starts_on, ends_on, nightly_minor, weekend_minor, min_nights) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, dataId, input.unit_id, input.name, input.starts_on, input.ends_on, input.nightly_minor, input.weekend_minor ?? null, input.min_nights ?? null]);
  const out = (await listRateRules(dataId, input.unit_id)).find((r) => r.id === id);
  if (!out) throw notFound("Season");
  return out;
}
export async function deleteRateRule(dataId: string, id: string): Promise<boolean> {
  return (await query(`DELETE FROM prop_rate_rules WHERE id = $1 AND user_id = $2 RETURNING id`, [id, dataId])).length > 0;
}

export function stayLines(unit: Pick<UnitDTO, "name" | "stay_tax_bp">, q: StayQuote, checkIn: string, checkOut: string): LineItem[] {
  const lines: LineItem[] = [{ description: `${unit.name}: ${q.nights.length} night${q.nights.length === 1 ? "" : "s"}, ${checkIn} to ${checkOut}${q.discount_minor > 0 ? " (length discount included)" : ""}`, qty: 1, unit_minor: q.nights_minor - q.discount_minor, tax_rate_bp: unit.stay_tax_bp }];
  if (q.cleaning_minor > 0) lines.push({ description: "Cleaning", qty: 1, unit_minor: q.cleaning_minor, tax_rate_bp: unit.stay_tax_bp });
  if (q.levy_minor > 0) lines.push({ description: "Visitor levy", qty: 1, unit_minor: q.levy_minor, tax_rate_bp: 0, ledger: "levy" });
  return lines;
}

/** Server-side price: the rate rules, then the organisation's own tax engine, so the quote equals the invoice. */
export async function priceStay(dataId: string, unit: UnitDTO, input: { check_in: string; check_out: string; guests: number }): Promise<{ quote: StayQuote; lines: LineItem[] }> {
  const r = quoteStay(unit, await listRateRules(dataId, unit.id), input);
  if (!r.ok) {
    const text: Record<typeof r.error, string> = {
      dates_invalid: "Choose valid dates", min_nights: `The minimum stay is ${r.limit} nights`, max_nights: `The maximum stay is ${r.limit} nights`, too_many_guests: `This place takes up to ${r.limit} guests`, not_priced: "These dates have no price yet",
    };
    throw new PropertyError(r.error, text[r.error], 422, r.limit !== undefined ? { limit: r.limit } : {});
  }
  const lines = stayLines(unit, r.quote, input.check_in, input.check_out);
  const totals = await resolveDocumentTotals(dataId, lines);
  return { quote: { ...r.quote, tax_minor: totals.tax_minor, total_minor: totals.total_minor }, lines };
}

/** Days that cannot be booked between two dates, with the reason kept private. */
export async function unavailableNights(dataId: string, unitId: string, from: string, to: string): Promise<Set<string>> {
  const out = new Set<string>();
  const add = (a: string, b: string) => {
    for (const n of nightsOf(a < from ? from : a, b > to ? to : b)) out.add(n);
  };
  const [nights, leases, blocks] = await Promise.all([
    query<{ night: string }>(`SELECT night::text AS night FROM prop_stay_nights WHERE user_id = $1 AND unit_id = $2 AND night >= $3::date AND night < $4::date`, [dataId, unitId, from, to]),
    query<{ s: string; e: string | null }>(`SELECT start_date::text AS s, end_date::text AS e FROM prop_leases WHERE user_id = $1 AND unit_id = $2 AND status IN ('out_for_signature', 'signed', 'active', 'notice') AND start_date < $4::date AND (end_date IS NULL OR end_date >= $3::date)`, [dataId, unitId, from, to]),
    query<{ s: string; e: string }>(`SELECT starts_on::text AS s, ends_on::text AS e FROM prop_blocks WHERE user_id = $1 AND unit_id = $2 AND starts_on < $4::date AND ends_on > $3::date`, [dataId, unitId, from, to]),
  ]);
  for (const n of nights) out.add(n.night);
  for (const l of leases) add(l.s, l.e ? addDays(l.e, 1) : to);
  for (const b of blocks) add(b.s, b.e);
  return out;
}

export interface AvailabilityRow {
  unit_id: string;
  unit_name: string;
  property_name: string;
  from: string;
  to: string;
  free_nights: number;
  booked_nights: string[];
}
export async function availability(dataId: string, from: string, to: string, opts: { unitId?: string | null } = {}): Promise<AvailabilityRow[]> {
  const units = await query<{ id: string; name: string; property_name: string }>(
    `SELECT u.id, u.name, p.name AS property_name FROM prop_units u JOIN prop_properties p ON p.id = u.property_id AND p.user_id = u.user_id WHERE u.user_id = $1 AND u.status = 'active' AND p.status = 'active'${opts.unitId ? " AND u.id = $2" : ""} ORDER BY p.name, u.name LIMIT 100`,
    opts.unitId ? [dataId, opts.unitId] : [dataId]
  );
  const days = Math.max(0, daysBetween(from, to));
  const out: AvailabilityRow[] = [];
  for (const u of units) {
    const busy = [...(await unavailableNights(dataId, u.id, from, to))].sort();
    out.push({ unit_id: u.id, unit_name: u.name, property_name: u.property_name, from, to, free_nights: days - busy.length, booked_nights: busy });
  }
  return out;
}

/* ─── booking ───────────────────────────────────────────────────────────── */

/** Take the nights. Throws 409 when any of them is gone. */
async function takeNights(dataId: string, stayId: string, unitId: string, checkIn: string, checkOut: string, write: (c: import("pg").PoolClient) => Promise<void>): Promise<void> {
  try {
    await withRetry(() =>
      transaction(async (c) => {
        await claimUnit(c, dataId, unitId);
        await assertUnitFree(c, dataId, unitId, { from: checkIn, to: checkOut, excludeStayId: stayId, blocks: true });
        await write(c);
        const nights = nightsOf(checkIn, checkOut);
        const ids = nights.map(() => randomUUID());
        await c.query(`INSERT INTO prop_stay_nights (id, user_id, unit_id, night, stay_id) SELECT x.id, $1, $2, x.night::date, $3 FROM unnest($4::text[], $5::text[]) AS x(id, night)`, [dataId, unitId, stayId, ids, nights]);
      })
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new PropertyError("unavailable", "The unit is booked for some of these dates", 409);
    throw err;
  }
}

interface NewStay {
  unit: UnitDTO;
  check_in: string;
  check_out: string;
  guests: number;
  name: string;
  email: string;
  phone: string | null;
  notes: string | null;
  source: "direct" | "staff";
  quote: StayQuote;
  lines: LineItem[];
}

async function book(dataId: string, n: NewStay): Promise<{ stay: StayDTO; token: string; pay_url: string | null }> {
  const today = todayIn(n.unit.timezone);
  if (n.check_in < today) throw new PropertyError("dates_invalid", "The arrival date is in the past", 422);
  const payable = await canTakePayments(dataId, n.unit.currency);
  if (n.source === "direct" && n.quote.total_minor > 0 && !payable) throw new PropertyError("payments_unavailable", "Online payment is not available right now", 503);
  if (daysBetween(today, n.check_out) > 730) throw new PropertyError("dates_invalid", "Book at most two years ahead", 422);
  const id = randomUUID();
  const code = await nextDocNumber(dataId, "stay");
  await takeNights(dataId, id, n.unit.id, n.check_in, n.check_out, async (c) => {
    await c.query(
      `INSERT INTO prop_stays (id, user_id, code, property_id, unit_id, status, source, guest_name, guest_email, guest_phone, guests, check_in, check_out, nights, quote, currency, total_minor, policy, notes, hold_expires_at)
       VALUES ($1,$2,$3,$4,$5,'held',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NOW() + make_interval(mins => $19::int))`,
      [id, dataId, code, n.unit.property_id, n.unit.id, n.source, n.name, n.email, n.phone, n.guests, n.check_in, n.check_out, daysBetween(n.check_in, n.check_out), JSON.stringify(n.quote), n.unit.currency, n.quote.total_minor, n.unit.cancellation_policy, n.notes, n.source === "staff" ? 24 * 60 : HOLD_MINUTES]
    );
  });
  try {
    const { token } = await issueGuestToken(dataId, id, n.check_out, n.email);
    const contactId = await matchOrCreateContact(dataId, { name: n.name, email: n.email, phone: n.phone, tag: "guest" });
    await query(`UPDATE prop_stays SET contact_id = $3 WHERE id = $1 AND user_id = $2`, [id, dataId, contactId]);
    if (n.quote.total_minor <= 0) {
      await confirmStay(dataId, id);
      return { stay: await need(dataId, id), token, pay_url: null };
    }
    const inv = await issueInvoice(dataId, { marker: `prop-stay:${id}`, contactId, currency: n.unit.currency, items: n.lines, dueDate: today, notes: `Stay ${code}`, send: false });
    if (inv.total_minor !== n.quote.total_minor) {
      await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [inv.id, dataId]);
      throw new PropertyError("price_changed", "The price changed. Check the new total and book again.", 409);
    }
    await query(`UPDATE prop_stays SET invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, inv.id]);
    // Booked by staff without online payments: they collect it another way.
    const pay = payable ? await createPayLink(dataId, inv.id) : null;
    return { stay: await need(dataId, id), token, pay_url: pay?.url ?? null };
  } catch (err) {
    await releaseStay(dataId, id, "cancelled", ["held"]).catch((e) => console.error(`[property] stay ${id} rollback failed:`, e));
    throw err;
  }
}

export async function bookPublic(dataId: string, unit: UnitDTO, input: z.infer<typeof PublicStay>): Promise<{ stay: StayDTO; token: string; pay_url: string | null }> {
  if (!unit.stays_enabled) throw notFound("Unit");
  // Holds cost nothing to make, so one address cannot park a calendar.
  const open = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM prop_stays WHERE user_id = $1 AND status = 'held' AND lower(guest_email) = $2`, [dataId, input.email]);
  if (Number(open?.n ?? 0) >= 3) throw new PropertyError("too_many_holds", "Pay for the bookings you already hold first", 429);
  const { quote, lines } = await priceStay(dataId, unit, input);
  if (quote.total_minor !== input.expected_total_minor) throw new PropertyError("price_changed", "The price changed. Check the new total and book again.", 409, { total_minor: quote.total_minor });
  return book(dataId, { unit, check_in: input.check_in, check_out: input.check_out, guests: input.guests, name: input.name, email: input.email, phone: input.phone ?? null, notes: input.notes ?? null, source: "direct", quote, lines });
}

/** Booked by staff, optionally at an agreed total. The guest gets a payment link; the dates are held for a day. */
export async function bookByStaff(dataId: string, input: z.infer<typeof StaffStay>): Promise<{ stay: StayDTO; token: string; pay_url: string | null }> {
  const unit = await requireUnit(dataId, input.unit_id);
  let priced = await priceStay(dataId, unit, input);
  if (input.total_minor !== undefined && input.total_minor !== priced.quote.total_minor) {
    const lines: LineItem[] = [{ description: `${unit.name}: ${input.check_in} to ${input.check_out} (agreed price)`, qty: 1, unit_minor: input.total_minor, tax_rate_bp: 0 }];
    const totals = await resolveDocumentTotals(dataId, lines);
    priced = { lines, quote: { ...priced.quote, nights_minor: input.total_minor, discount_minor: 0, cleaning_minor: 0, levy_minor: 0, tax_minor: totals.tax_minor, total_minor: totals.total_minor } };
  }
  const out = await book(dataId, { unit, check_in: input.check_in, check_out: input.check_out, guests: input.guests, name: input.name, email: input.email, phone: input.phone ?? null, notes: input.notes ?? null, source: "staff", ...priced });
  if (out.pay_url) await emailGuest(dataId, out.stay, "pay", { url: out.pay_url });
  return out;
}

async function emailGuest(dataId: string, s: StayDTO, kind: "pay" | "confirmed" | "cancelled" | "refunded_late", o: { url?: string; refund?: number } = {}): Promise<void> {
  try {
    const i18n = await getRecipientI18n(dataId, { contactId: s.contact_id, email: s.guest_email });
    const day = (d: string) => i18n.fmt.date(`${d}T00:00:00Z`, { dateStyle: "long", timeZone: "UTC" });
    const vars = { name: s.guest_name, unit: `${s.property_name}, ${s.unit_name}`, checkIn: day(s.check_in), checkOut: day(s.check_out), code: s.code, url: o.url ?? "", total: i18n.fmt.money(s.total_minor, s.currency), refund: i18n.fmt.money(o.refund ?? 0, s.currency), brand: (await orgFor(dataId))?.name ?? "" };
    const keys = {
      pay: ["public.stay.mail.paySubject", "public.stay.mail.payBody"], confirmed: ["public.stay.mail.confirmedSubject", "public.stay.mail.confirmedBody"], cancelled: ["public.stay.mail.cancelledSubject", "public.stay.mail.cancelledBody"],
      refunded_late: ["public.stay.mail.lateSubject", "public.stay.mail.lateBody"],
    } as const;
    await enqueueNotification(dataId, { channel: "email", recipient: s.guest_email, subject: i18n.t(keys[kind][0], vars), body: i18n.t(keys[kind][1], vars), data: { kind: `stay_${kind}`, stay_id: s.id, locale: i18n.locale } });
  } catch (err) {
    console.error(`[property] stay email failed for ${s.id}:`, err instanceof Error ? err.message : err);
  }
}

/** A guest link that works until 60 days after departure. Several can be live: the browser keeps one, the email carries another. */
async function issueGuestToken(dataId: string, stayId: string, checkOut: string, email: string): Promise<{ token: string; url: string }> {
  const ttl = Math.max(1, daysBetween(ymd(new Date()), checkOut) + 60);
  const { token } = await issueShareToken(dataId, "stay", stayId, ttl, { recipient: email });
  return { token, url: await guestUrl(dataId, token) };
}
export async function guestUrl(dataId: string, token: string): Promise<string> {
  const org = await orgFor(dataId);
  return `${appOrigin()}/stay/${encodeURIComponent(org?.slug ?? "guest")}/booking/${token}`;
}

/** held → confirmed, once. Plans the clean and sends the guest their booking link. */
export async function confirmStay(dataId: string, stayId: string): Promise<boolean> {
  const moved = await withRetry(() => query(`UPDATE prop_stays SET status = 'confirmed', confirmed_at = NOW(), hold_expires_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'held' RETURNING id`, [stayId, dataId]));
  if (moved.length === 0) return false;
  const s = await need(dataId, stayId);
  await planClean(dataId, s);
  await emailGuest(dataId, s, "confirmed", { url: (await issueGuestToken(dataId, stayId, s.check_out, s.guest_email)).url });
  await query(`UPDATE prop_stays SET instructions_sent_at = NOW() WHERE id = $1 AND user_id = $2`, [stayId, dataId]);
  void emitEvent(dataId, { type: "stay.booked", entity: "prop_stay", entityId: stayId, data: { code: s.code, unit_id: s.unit_id, check_in: s.check_in, check_out: s.check_out, guests: s.guests, total_minor: s.total_minor, currency: s.currency, contact_id: s.contact_id, source: s.source } });
  return true;
}

/** Let go of the nights and void an unpaid invoice. Conditional on the current status, so it happens once. */
export async function releaseStay(dataId: string, stayId: string, to: "cancelled" | "expired" | "no_show", from: readonly StayStatus[]): Promise<boolean> {
  let invoiceId: string | null = null;
  let ok = false;
  await withRetry(() =>
    transaction(async (c) => {
      const r = await c.query<{ invoice_id: string | null }>(`UPDATE prop_stays SET status = $3, cancelled_at = NOW(), hold_expires_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = ANY($4::text[]) RETURNING invoice_id`, [stayId, dataId, to, [...from]]);
      ok = (r.rowCount ?? 0) > 0;
      if (!ok) return;
      invoiceId = r.rows[0].invoice_id;
      await c.query(`DELETE FROM prop_stay_nights WHERE user_id = $1 AND stay_id = $2`, [dataId, stayId]);
      await c.query(`DELETE FROM prop_housekeeping WHERE user_id = $1 AND stay_id = $2 AND status = 'todo'`, [dataId, stayId]);
    })
  );
  if (ok && invoiceId) await voidUnpaid(dataId, invoiceId);
  return ok;
}

/* ─── payment hooks ─────────────────────────────────────────────────────── */

/** Called when an invoice becomes paid. */
export async function onStayInvoicePaid(dataId: string, invoiceId: string): Promise<void> {
  const r = await queryOne<{ id: string; status: string }>(`SELECT id, status FROM prop_stays WHERE user_id = $1 AND invoice_id = $2`, [dataId, invoiceId]);
  if (!r) return;
  if (r.status === "held" && (await confirmStay(dataId, r.id))) return;
  // Read again: the hold may have lapsed between the read above and the confirmation.
  const now = await queryOne<{ status: string }>(`SELECT status FROM prop_stays WHERE user_id = $1 AND id = $2`, [dataId, r.id]);
  if (now?.status === "expired" || now?.status === "cancelled") await settleLatePayment(dataId, r.id, invoiceId);
}

/** A checkout paid after the hold lapsed (its invoice is void): reopen it so the money can be recorded. */
export async function reopenLapsedStay(dataId: string, invoiceId: string): Promise<boolean> {
  const r = await queryOne<{ id: string }>(`SELECT id FROM prop_stays WHERE user_id = $1 AND invoice_id = $2 AND status IN ('expired', 'cancelled')`, [dataId, invoiceId]);
  if (!r) return false;
  return (await withRetry(() => query(`UPDATE invoices SET status = 'sent', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'void' RETURNING id`, [invoiceId, dataId]))).length > 0;
}

async function settleLatePayment(dataId: string, stayId: string, invoiceId: string): Promise<void> {
  const s = await need(dataId, stayId);
  if (s.status === "expired" && s.check_in >= ymd(new Date())) {
    let retaken = false;
    try {
      await takeNights(dataId, stayId, s.unit_id, s.check_in, s.check_out, async (c) => {
        const r = await c.query(`UPDATE prop_stays SET status = 'held', cancelled_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'expired' RETURNING id`, [stayId, dataId]);
        if ((r.rowCount ?? 0) === 0) throw new PropertyError("conflict", "Stay changed", 409);
      });
      retaken = true;
    } catch (err) {
      if (!(err instanceof PropertyError)) throw err;
    }
    if (retaken) {
      await confirmStay(dataId, stayId);
      return;
    }
  }
  // Claim the refund before calling the provider; a second delivery of the same event stops here.
  const claimed = await withRetry(() => query(`UPDATE prop_stays SET refund_status = 'refunding', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('expired', 'cancelled') AND refund_status IS NULL RETURNING id`, [stayId, dataId]));
  if (claimed.length === 0) return;
  const inv = await getInvoice(dataId, invoiceId);
  const back = inv ? await refundInvoice(dataId, invoiceId, inv.paid_minor, "The dates were no longer available") : 0;
  const all = inv !== null && back === inv.paid_minor;
  await query(`UPDATE prop_stays SET refund_status = $3, refund_minor = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [stayId, dataId, all ? "refunded" : "failed", back]);
  if (all) {
    await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
    await emailGuest(dataId, s, "refunded_late", { refund: back });
  }
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, `Late payment for stay ${s.code}`, all ? "The dates were gone, so the payment was refunded." : "The dates were gone and the refund failed. Refund it by hand."]).catch(() => undefined);
}

async function refundInvoice(dataId: string, invoiceId: string, amount: number, reason: string): Promise<number> {
  let left = amount;
  for (const p of await listPayments(invoiceId)) {
    if (left <= 0) break;
    const free = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
    if (p.status !== "succeeded" || free <= 0 || p.provider === "security_deposit") continue;
    const part = Math.min(free, left);
    try {
      await refundPayment(dataId, invoiceId, { paymentId: p.id, amount_minor: part, reason });
      left -= part;
    } catch (err) {
      console.error(`[property] refund of payment ${p.id} failed:`, err instanceof Error ? err.message : err);
    }
  }
  return amount - left;
}

/* ─── cancel ────────────────────────────────────────────────────────────── */

export function policyRefund(s: Pick<StayDTO, "policy" | "check_in">, paidMinor: number, today: string): number {
  return Math.floor((paidMinor * refundShareBp(s.policy, daysBetween(today, s.check_in))) / 10_000);
}

/**
 * Cancel a stay: the nights are released first (once), then the policy's share goes back. `overrideMinor`
 * is for staff. A part refund gets a matching credit note, so the books show what was really earned.
 */
export async function cancelStay(dataId: string, stayId: string, o: { overrideMinor?: number; reason?: string | null; byGuest: boolean }): Promise<StayDTO> {
  const s = await need(dataId, stayId);
  const unit = await requireUnit(dataId, s.unit_id);
  if (!(await releaseStay(dataId, stayId, "cancelled", ["held", "confirmed"]))) throw new PropertyError("conflict", "This stay can no longer be cancelled", 409);
  // Read the money after the release: a payment that landed a moment ago counts.
  const inv = s.invoice_id ? await getInvoice(dataId, s.invoice_id) : null;
  const paid = inv ? inv.paid_minor : 0;
  const refund = Math.min(paid, o.overrideMinor ?? policyRefund(s, paid, todayIn(unit.timezone)));
  let back = 0;
  // Claim the refund: the late-payment path and this one can never both pay it out.
  const mine = paid > 0 && (await withRetry(() => query(`UPDATE prop_stays SET refund_status = 'refunding', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND refund_status IS NULL RETURNING id`, [stayId, dataId]))).length > 0;
  if (mine && refund === 0) await query(`UPDATE prop_stays SET refund_status = 'none', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [stayId, dataId]);
  if (mine && inv && refund > 0) {
    back = await refundInvoice(dataId, inv.id, refund, o.reason ?? `Stay ${s.code} cancelled`);
    if (back > 0 && back === inv.total_minor && back === paid) await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [inv.id, dataId]);
    else if (back > 0) {
      await creditFor(dataId, inv.id, back, unit.stay_tax_bp, s);
      await query(`UPDATE invoices SET due_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [inv.id, dataId]);
      await recomputeInvoiceStatus(inv.id);
    }
    await query(`UPDATE prop_stays SET refund_status = $3, refund_minor = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [stayId, dataId, back === refund ? "refunded" : "failed", back]);
    if (back !== refund) await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, `Refund for stay ${s.code} needs attention`, "The provider did not return the whole amount. Refund the rest by hand."]).catch(() => undefined);
  }
  const out = await need(dataId, stayId);
  if (s.status === "confirmed") await emailGuest(dataId, out, "cancelled", { refund: back });
  void emitEvent(dataId, { type: "stay.cancelled", entity: "prop_stay", entityId: stayId, data: { code: s.code, unit_id: s.unit_id, check_in: s.check_in, refund_minor: back, currency: s.currency, by_guest: o.byGuest } });
  return out;
}

async function creditFor(dataId: string, invoiceId: string, gross: number, taxBp: number, s: StayDTO): Promise<void> {
  const inclusive = (await getBillingSettings(dataId)).prices_include_tax;
  const taxed = (s.quote?.tax_minor ?? 0) > 0 && taxBp > 0;
  const items: LineItem[] = [];
  if (!taxed || inclusive) items.push({ description: `Stay ${s.code} cancelled`, qty: 1, unit_minor: gross, tax_rate_bp: taxed ? taxBp : 0 });
  else {
    const net = Math.round((gross * 10_000) / (10_000 + taxBp));
    const rest = gross - net - Math.floor((net * taxBp) / 10_000 + 0.5);
    items.push({ description: `Stay ${s.code} cancelled`, qty: 1, unit_minor: net, tax_rate_bp: taxBp });
    if (rest !== 0) items.push({ description: "Rounding", qty: 1, unit_minor: rest, tax_rate_bp: 0 });
  }
  await createCreditNote(dataId, { invoice_id: invoiceId, items, reason: `Stay ${s.code} cancelled`, issue: true }).catch((err) => console.error(`[property] credit note for stay ${s.id} failed:`, err instanceof Error ? err.message : err));
}

export async function runStayAction(dataId: string, id: string, input: StayActionInput, actor: string): Promise<StayDTO> {
  const s = await need(dataId, id);
  const move = async (from: StayStatus[], set: string) => {
    const r = await withRetry(() => query(`UPDATE prop_stays SET ${set}, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = ANY($3::text[]) RETURNING id`, [id, dataId, from]));
    if (r.length === 0) throw new PropertyError("conflict", `A ${s.status.replace(/_/g, " ")} stay cannot do that`, 409);
  };
  switch (input.action) {
    case "cancel":
      return cancelStay(dataId, id, { overrideMinor: input.refund_minor, reason: input.reason ?? null, byGuest: false });
    case "check_in":
      await move(["confirmed"], "status = 'checked_in', checked_in_at = NOW()");
      return need(dataId, id);
    case "check_out":
      await move(["checked_in"], "status = 'checked_out', checked_out_at = NOW()");
      void emitEvent(dataId, { type: "stay.checked_out", entity: "prop_stay", entityId: id, data: { code: s.code, unit_id: s.unit_id, contact_id: s.contact_id, actor } });
      // Leaving early frees the remaining nights.
      await query(`DELETE FROM prop_stay_nights WHERE user_id = $1 AND stay_id = $2 AND night >= $3::date`, [dataId, id, todayIn((await requireUnit(dataId, s.unit_id)).timezone)]);
      return need(dataId, id);
    case "no_show":
      if (!(await releaseStay(dataId, id, "no_show", ["confirmed"]))) throw new PropertyError("conflict", "Only a confirmed stay can be a no-show", 409);
      return need(dataId, id);
    case "resend_link": {
      if (!["confirmed", "checked_in"].includes(s.status)) throw new PropertyError("conflict", "The stay is not confirmed", 409);
      // A new link replaces every earlier one (a forwarded or mistyped address loses access).
      await revokeShareTokens("stay", id);
      await emailGuest(dataId, s, "confirmed", { url: (await issueGuestToken(dataId, id, s.check_out, s.guest_email)).url });
      return need(dataId, id);
    }
  }
}

/* ─── guest register ────────────────────────────────────────────────────── */

export interface StayGuest {
  id: string;
  full_name: string;
  nationality: string | null;
  date_of_birth: string | null;
  document_type: string | null;
  document_last4: string | null;
  is_lead: boolean;
}
export async function listGuests(dataId: string, stayId: string): Promise<StayGuest[]> {
  return query<StayGuest & Record<string, unknown>>(`SELECT id, full_name, nationality, date_of_birth::text AS date_of_birth, document_type, document_last4, is_lead FROM prop_stay_guests WHERE user_id = $1 AND stay_id = $2 ORDER BY is_lead DESC, created_at ASC, id ASC`, [dataId, stayId]);
}
/** Replace the guest register. Only the last four characters of a document are ever kept. */
export async function saveGuests(dataId: string, stayId: string, input: z.infer<typeof GuestRegister>): Promise<StayGuest[]> {
  const s = await need(dataId, stayId);
  if (!["confirmed", "checked_in"].includes(s.status)) throw new PropertyError("conflict", "The stay is not confirmed", 409);
  if (input.guests.length > s.guests) throw new PropertyError("too_many_guests", `The booking is for ${s.guests}`, 422, { limit: s.guests });
  await withRetry(() =>
    transaction(async (c) => {
      await c.query(`UPDATE prop_stays SET updated_at = NOW() WHERE id = $1 AND user_id = $2`, [stayId, dataId]);
      await c.query(`DELETE FROM prop_stay_guests WHERE user_id = $1 AND stay_id = $2`, [dataId, stayId]);
      for (const [i, g] of input.guests.entries()) {
        await c.query(`INSERT INTO prop_stay_guests (id, user_id, stay_id, full_name, nationality, date_of_birth, document_type, document_last4, is_lead) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(), dataId, stayId, g.full_name, g.nationality ?? null, g.date_of_birth ?? null, g.document_type ?? null, g.document_last4 || null, i === 0]);
      }
    })
  );
  return listGuests(dataId, stayId);
}

/* ─── blocks ────────────────────────────────────────────────────────────── */

export interface BlockDTO { id: string; unit_id: string; feed_id: string | null; reason: string; summary: string | null; starts_on: string; ends_on: string }
export async function listBlocks(dataId: string, o: { unitId?: string | null; from?: string | null; to?: string | null } = {}): Promise<BlockDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT id, unit_id, feed_id, reason, summary, starts_on::text AS starts_on, ends_on::text AS ends_on FROM prop_blocks WHERE user_id = $1`;
  if (o.unitId) { params.push(o.unitId); sql += ` AND unit_id = $${params.length}`; }
  if (o.from) { params.push(o.from); sql += ` AND ends_on > $${params.length}::date`; }
  if (o.to) { params.push(o.to); sql += ` AND starts_on < $${params.length}::date`; }
  return query<BlockDTO & Record<string, unknown>>(`${sql} ORDER BY starts_on ASC LIMIT 2000`, params);
}
export async function createBlock(dataId: string, input: z.infer<typeof BlockInput>, actor: string): Promise<BlockDTO> {
  const id = randomUUID();
  await withRetry(() =>
    transaction(async (c) => {
      await claimUnit(c, dataId, input.unit_id);
      await assertUnitFree(c, dataId, input.unit_id, { from: input.starts_on, to: input.ends_on });
      await c.query(`INSERT INTO prop_blocks (id, user_id, unit_id, reason, summary, starts_on, ends_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, dataId, input.unit_id, input.reason, input.summary ?? null, input.starts_on, input.ends_on, actor]);
    })
  );
  return { id, unit_id: input.unit_id, feed_id: null, reason: input.reason, summary: input.summary ?? null, starts_on: input.starts_on, ends_on: input.ends_on };
}
export async function deleteBlock(dataId: string, id: string): Promise<boolean> {
  return (await query(`DELETE FROM prop_blocks WHERE id = $1 AND user_id = $2 AND feed_id IS NULL RETURNING id`, [id, dataId])).length > 0;
}

/* ─── housekeeping ──────────────────────────────────────────────────────── */

export interface HousekeepingDTO { id: string; unit_id: string; unit_name: string; property_name: string; stay_id: string | null; due_on: string; status: string; staff_id: string | null; staff_name: string | null; notes: string | null; next_check_in: string | null; completed_at: string | null }
async function planClean(dataId: string, s: StayDTO): Promise<void> {
  await query(`INSERT INTO prop_housekeeping (id, user_id, unit_id, stay_id, dedupe_key, due_on) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id, dedupe_key) DO UPDATE SET due_on = EXCLUDED.due_on, updated_at = NOW()`, [randomUUID(), dataId, s.unit_id, s.id, `stay:${s.id}`, s.check_out]);
}
export async function listHousekeeping(dataId: string, o: { from: string; to: string }): Promise<HousekeepingDTO[]> {
  const rows = await query<Omit<HousekeepingDTO, "completed_at"> & { completed_at: Ts | null }>(
    `SELECT h.id, h.unit_id, u.name AS unit_name, p.name AS property_name, h.stay_id, h.due_on::text AS due_on, h.status, h.staff_id, sp.display_name AS staff_name, h.notes, h.completed_at,
            (SELECT MIN(s.check_in)::text FROM prop_stays s WHERE s.user_id = h.user_id AND s.unit_id = h.unit_id AND s.status = 'confirmed' AND s.check_in >= h.due_on) AS next_check_in
       FROM prop_housekeeping h JOIN prop_units u ON u.id = h.unit_id AND u.user_id = h.user_id JOIN prop_properties p ON p.id = u.property_id AND p.user_id = u.user_id LEFT JOIN staff_profiles sp ON sp.id = h.staff_id AND sp.user_id = h.user_id
      WHERE h.user_id = $1 AND (h.due_on BETWEEN $2::date AND $3::date OR (h.due_on < $2::date AND h.status IN ('todo', 'in_progress'))) ORDER BY h.due_on ASC, p.name, u.name LIMIT 500`,
    [dataId, o.from, o.to]
  );
  return rows.map((r) => ({ ...r, completed_at: isoOrNull(r.completed_at) }));
}
export async function updateHousekeeping(dataId: string, id: string, patch: z.infer<typeof HousekeepingPatch>): Promise<void> {
  if (patch.staff_id) await assertStaff(dataId, patch.staff_id);
  const sets: string[] = [];
  const params: unknown[] = [id, dataId];
  if (patch.status) { params.push(patch.status); sets.push(`status = $${params.length}`, `completed_at = ${patch.status === "done" || patch.status === "inspected" ? "COALESCE(completed_at, NOW())" : "NULL"}`); }
  if (patch.staff_id !== undefined) { params.push(patch.staff_id); sets.push(`staff_id = $${params.length}`); }
  if (patch.notes !== undefined) { params.push(patch.notes); sets.push(`notes = $${params.length}`); }
  const rows = await query(`UPDATE prop_housekeeping SET ${sets.length ? `${sets.join(", ")}, ` : ""}updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id`, params);
  if (rows.length === 0) throw notFound("Task");
}

/* ─── sweep ─────────────────────────────────────────────────────────────── */

export async function expireStayHolds(limit = 200): Promise<number> {
  const due = await query<{ id: string; user_id: string; invoice_id: string | null }>(`SELECT id, user_id, invoice_id FROM prop_stays WHERE status = 'held' AND hold_expires_at < NOW() ORDER BY hold_expires_at ASC LIMIT $1`, [limit]);
  let n = 0;
  for (const s of due) {
    try {
      const inv = s.invoice_id ? await queryOne<{ status: string; paid_minor: string }>(`SELECT status, paid_minor FROM invoices WHERE id = $1 AND user_id = $2`, [s.invoice_id, s.user_id]) : null;
      if (inv?.status === "paid") {
        // Paid, but the hook did not run: confirm instead of giving the nights away.
        await confirmStay(s.user_id, s.id);
        continue;
      }
      if (inv && Number(inv.paid_minor) > 0) {
        await query(`UPDATE prop_stays SET hold_expires_at = NOW() + INTERVAL '1 day' WHERE id = $1 AND user_id = $2`, [s.id, s.user_id]);
        continue;
      }
      if (await releaseStay(s.user_id, s.id, "expired", ["held"])) n++;
    } catch (err) {
      console.error(`[property] hold ${s.id} expiry failed:`, err instanceof Error ? err.message : err);
    }
  }
  return n;
}

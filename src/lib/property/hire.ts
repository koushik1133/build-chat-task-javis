import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import type { LineItem } from "@/lib/money/items";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { orgTimezone } from "@/lib/calendar/booking";
import { zonedParts } from "@/lib/calendar/slots";
import { getInvoice } from "@/lib/money/invoices";
import { creditDown, issueInvoice, refundInvoice, undoSale, voidUnpaid } from "./billing";
import { depositFor, ensureDeposit, releaseDeposit, type DepositDTO } from "./deposits";
import { isUniqueViolation, notFound, PropertyError } from "./errors";
import { hireExtras, priceHire, ymd, type HireActionInput, type HireBookingInput, type HireItemInput, type HireItemPatch, type HirePrice, type HireStatus } from "./pure";
import { assertContact, iso, isoOrNull, matchOrCreateContact, parseJson, setClause, type Ts } from "./store";
import { resolveCurrency } from "@/lib/money/workspace-currency";

/**
 * Vehicle and equipment hire. An item can stand for a stocked product: then its capacity is the stock on
 * hand and it shares availability with equipment checkouts (src/lib/inventory/stock.ts), both ways. Every
 * reservation and every checkout of such a product bumps the item's `version` in its own transaction, so
 * the two can never promise the same unit for the same time.
 */

export interface HireItemDTO {
  id: string;
  kind: "vehicle" | "equipment";
  name: string;
  registration: string | null;
  description: string | null;
  product_id: string | null;
  product_name: string | null;
  qty: number;
  currency: string;
  hourly_minor: number;
  daily_minor: number;
  deposit_minor: number;
  tax_bp: number;
  usage_unit: string | null;
  included_per_day: number;
  overage_minor: number;
  late_hourly_minor: number;
  buffer_minutes: number;
  current_reading: number;
  status: string;
  created_at: string;
}
type ItemRow = Omit<HireItemDTO, "hourly_minor" | "daily_minor" | "deposit_minor" | "overage_minor" | "late_hourly_minor" | "current_reading" | "created_at" | "kind" | "qty"> & { kind: string; qty: number; hourly_minor: string; daily_minor: string; deposit_minor: string; overage_minor: string; late_hourly_minor: string; current_reading: string; created_at: Ts; track_stock: boolean | null; stock_on_hand: number | null };
const I_SELECT = `SELECT h.id, h.kind, h.name, h.registration, h.description, h.product_id, p.name AS product_name, h.qty, h.currency, h.hourly_minor, h.daily_minor, h.deposit_minor, h.tax_bp, h.usage_unit, h.included_per_day, h.overage_minor, h.late_hourly_minor, h.buffer_minutes, h.current_reading, h.status, h.created_at,
  p.track_stock, p.stock_on_hand FROM hire_items h LEFT JOIN products p ON p.id = h.product_id AND p.user_id = h.user_id`;
function toItem(r: ItemRow): HireItemDTO {
  const { track_stock, stock_on_hand, ...rest } = r;
  return {
    ...rest, kind: r.kind === "vehicle" ? "vehicle" : "equipment", qty: track_stock ? Number(stock_on_hand ?? 0) : Number(r.qty), hourly_minor: Number(r.hourly_minor), daily_minor: Number(r.daily_minor), deposit_minor: Number(r.deposit_minor), overage_minor: Number(r.overage_minor),
    late_hourly_minor: Number(r.late_hourly_minor), current_reading: Number(r.current_reading), created_at: iso(r.created_at),
  };
}

export async function listHireItems(dataId: string, opts: { includeArchived?: boolean; cursor?: Cursor | null; limit?: number } = {}): Promise<HireItemDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${I_SELECT} WHERE h.user_id = $1${opts.includeArchived ? "" : " AND h.status = 'active'"}`;
  sql += keysetClause(opts.cursor ?? null, params, { alias: "h." });
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<ItemRow>(`${sql} ORDER BY ${keysetOrder("h.")} LIMIT $${params.length}`, params)).map(toItem);
}
export async function getHireItem(dataId: string, id: string): Promise<HireItemDTO | null> {
  const r = await queryOne<ItemRow>(`${I_SELECT} WHERE h.user_id = $1 AND h.id = $2`, [dataId, id]);
  return r ? toItem(r) : null;
}

export async function createHireItem(dataId: string, input: z.infer<typeof HireItemInput>): Promise<HireItemDTO> {
  if (input.product_id && !(await queryOne(`SELECT id FROM products WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL AND options IS NULL`, [dataId, input.product_id]))) throw notFound("Product");
  if (!input.hourly_minor && !input.daily_minor) throw new PropertyError("rate_required", "Set an hourly or a daily rate");
  const id = randomUUID();
  const currency = await resolveCurrency(dataId, input.currency);
  try {
    await query(
      `INSERT INTO hire_items (id, user_id, kind, name, registration, description, product_id, qty, currency, hourly_minor, daily_minor, deposit_minor, tax_bp, usage_unit, included_per_day, overage_minor, late_hourly_minor, buffer_minutes, current_reading) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [id, dataId, input.kind, input.name, input.registration ?? null, input.description ?? null, input.product_id ?? null, input.qty ?? 1, currency, input.hourly_minor ?? 0, input.daily_minor ?? 0, input.deposit_minor ?? 0, input.tax_bp ?? 0, input.usage_unit ?? null, input.included_per_day ?? 0, input.overage_minor ?? 0, input.late_hourly_minor ?? 0, input.buffer_minutes ?? 0, input.current_reading ?? 0]
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new PropertyError("product_taken", "That product is already offered for hire", 409);
    throw err;
  }
  const out = await getHireItem(dataId, id);
  if (!out) throw notFound("Item");
  return out;
}

export async function updateHireItem(dataId: string, id: string, patch: z.infer<typeof HireItemPatch>): Promise<HireItemDTO> {
  const item = await getHireItem(dataId, id);
  if (!item) throw notFound("Item");
  if (patch.status === "archived" && (await queryOne(`SELECT id FROM hire_bookings WHERE user_id = $1 AND item_id = $2 AND status IN ('reserved', 'out') LIMIT 1`, [dataId, id]))) throw new PropertyError("in_use", "This item still has bookings", 409);
  const set = setClause({ ...patch }, 3);
  await query(`UPDATE hire_items SET ${set.sql ? `${set.sql}, ` : ""}updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, ...set.params]);
  return (await getHireItem(dataId, id)) ?? item;
}

/* ─── availability ──────────────────────────────────────────────────────── */

interface Busy { from: number; to: number; qty: number }

/** Most units in use at any moment of the window. */
export function peakUse(busy: readonly Busy[], from: number, to: number): number {
  const points = new Set<number>([from]);
  for (const b of busy) if (b.from > from && b.from < to) points.add(b.from);
  let peak = 0;
  for (const t of points) peak = Math.max(peak, busy.filter((b) => b.from <= t && b.to > t).reduce((a, b) => a + b.qty, 0));
  return peak;
}

type Q = <T extends Record<string, unknown>>(sql: string, params: unknown[]) => Promise<T[]>;
const viaClient = (c: PoolClient): Q => async <T extends Record<string, unknown>>(sql: string, params: unknown[]) => (await c.query<T>(sql, params)).rows;
const viaPool: Q = (sql, params) => query(sql, params);

async function freeUnits(q: Q, dataId: string, item: { id: string; product_id: string | null; qty: number; buffer_minutes: number }, from: Date, to: Date, excludeBooking?: string | null): Promise<number> {
  const buf = item.buffer_minutes * 60_000;
  const wide = { from: new Date(from.getTime() - buf).toISOString(), to: new Date(to.getTime() + buf).toISOString() };
  const bookings = await q<{ starts_at: Ts; ends_at: Ts; qty: number; status: string }>(
    // An item that is out stays in use until it comes back, however late.
    `SELECT starts_at, CASE WHEN status = 'out' AND ends_at < NOW() THEN NOW() + INTERVAL '1 hour' ELSE ends_at END AS ends_at, qty, status FROM hire_bookings WHERE user_id = $1 AND item_id = $2 AND status IN ('reserved', 'out') AND starts_at < $4::timestamptz AND (ends_at > $3::timestamptz OR status = 'out') AND id <> $5`,
    [dataId, item.id, wide.from, wide.to, excludeBooking ?? ""]
  );
  const busy: Busy[] = bookings.map((b) => ({ from: new Date(b.starts_at).getTime() - buf, to: new Date(b.ends_at).getTime() + buf, qty: Number(b.qty) }));
  let capacity = item.qty;
  if (item.product_id) {
    const p = (await q<{ track_stock: boolean; stock_on_hand: number }>(`SELECT track_stock, stock_on_hand FROM products WHERE user_id = $1 AND id = $2`, [dataId, item.product_id]))[0];
    if (p?.track_stock) capacity = Number(p.stock_on_hand);
    // Checkouts made by hire bookings are counted above; a checkout with no return date holds its units indefinitely.
    const outs = await q<{ created_at: Ts; due_back_at: Ts | null; qty: number }>(`SELECT created_at, due_back_at, qty FROM equipment_checkouts WHERE user_id = $1 AND product_id = $2 AND returned_at IS NULL AND NOT (COALESCE(ref_kind, '') = 'hire' AND EXISTS (SELECT 1 FROM hire_bookings b WHERE b.user_id = equipment_checkouts.user_id AND b.id = equipment_checkouts.ref_id AND b.status = 'out'))`, [dataId, item.product_id]);
    const now = Date.now();
    for (const o of outs) {
      const due = o.due_back_at ? new Date(o.due_back_at).getTime() : Number.MAX_SAFE_INTEGER;
      busy.push({ from: new Date(o.created_at).getTime(), to: due < now ? now + 3_600_000 : due, qty: Number(o.qty) });
    }
  }
  return capacity - peakUse(busy, from.getTime(), to.getTime());
}

export async function hireAvailability(dataId: string, itemId: string, from: Date, to: Date): Promise<number> {
  const item = await getHireItem(dataId, itemId);
  if (!item) throw notFound("Item");
  return Math.max(0, await freeUnits(viaPool, dataId, item, from, to));
}

/** True when a checkout belongs to a hire booking that has just gone out (its units are already counted). */
export async function isHireCheckout(dataId: string, productId: string, bookingId: string | null | undefined): Promise<boolean> {
  if (!bookingId) return false;
  return Boolean(await queryOne(`SELECT b.id FROM hire_bookings b JOIN hire_items h ON h.id = b.item_id AND h.user_id = b.user_id WHERE b.user_id = $1 AND b.id = $2 AND b.status = 'out' AND b.checkout_id IS NULL AND h.product_id = $3`, [dataId, bookingId, productId]));
}

/**
 * Used by `checkoutEquipment`: insert the checkout only if the units are not promised to a hire booking.
 * Returns false when the product is not offered for hire (the caller inserts as before).
 */
export async function guardedCheckout(dataId: string, productId: string, qty: number, dueBackAt: string | null, insert: (c: PoolClient) => Promise<unknown>): Promise<boolean> {
  const offered = await queryOne<{ id: string }>(`SELECT id FROM hire_items WHERE user_id = $1 AND product_id = $2 AND status = 'active'`, [dataId, productId]);
  if (!offered) return false;
  await withRetry(() =>
    transaction(async (c) => {
      const r = await c.query<{ id: string; product_id: string; qty: number; buffer_minutes: number }>(`UPDATE hire_items SET version = version + 1 WHERE user_id = $1 AND product_id = $2 RETURNING id, product_id, qty, buffer_minutes`, [dataId, productId]);
      const now = new Date();
      const until = dueBackAt ? new Date(dueBackAt) : new Date(now.getTime() + 365 * 86_400_000);
      const item = r.rows[0];
      if (item) {
        const free = await freeUnits(viaClient(c), dataId, { ...item, qty: Number(item.qty), buffer_minutes: Number(item.buffer_minutes) }, now, until > now ? until : new Date(now.getTime() + 3_600_000));
        if (free < qty) throw new PropertyError("reserved_for_hire", "These units are reserved for hire in that time", 409, { available: Math.max(0, free) });
      }
      await insert(c);
    })
  );
  return true;
}

/* ─── bookings ──────────────────────────────────────────────────────────── */

export interface HireBookingDTO {
  id: string;
  number: string;
  item_id: string;
  item_name: string;
  item_kind: string;
  usage_unit: string | null;
  qty: number;
  contact_id: string | null;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  status: HireStatus;
  starts_at: string;
  ends_at: string;
  quote: HirePrice | null;
  currency: string;
  total_minor: number;
  invoice_id: string | null;
  invoice_status: string | null;
  final_invoice_id: string | null;
  deposit_id: string | null;
  out_at: string | null;
  out_reading: number | null;
  out_condition: Record<string, unknown> | null;
  in_at: string | null;
  in_reading: number | null;
  in_condition: Record<string, unknown> | null;
  extra_minor: number;
  damage_minor: number;
  /** After a cancellation: refunding | refunded | failed | none; null when nothing was paid. */
  refund_status: string | null;
  refund_minor: number;
  notes: string | null;
  created_at: string;
}
type BRow = Omit<HireBookingDTO, "refund_minor" | "status" | "starts_at" | "ends_at" | "quote" | "total_minor" | "out_at" | "out_reading" | "out_condition" | "in_at" | "in_reading" | "in_condition" | "extra_minor" | "damage_minor" | "created_at"> & {
  status: string; starts_at: Ts; ends_at: Ts; quote: string | null; total_minor: string; out_at: Ts | null; out_reading: string | null; out_condition: string | null; in_at: Ts | null; in_reading: string | null; in_condition: string | null; extra_minor: string; damage_minor: string; refund_minor: string | null; created_at: Ts;
};
const B_SELECT = `SELECT b.id, b.number, b.item_id, h.name AS item_name, h.kind AS item_kind, h.usage_unit, b.qty, b.contact_id, b.customer_name, b.customer_email, b.customer_phone, b.status, b.starts_at, b.ends_at, b.quote, b.currency, b.total_minor, b.invoice_id, i.status AS invoice_status, b.final_invoice_id,
  b.deposit_id, b.out_at, b.out_reading, b.out_condition, b.in_at, b.in_reading, b.in_condition, b.extra_minor, b.damage_minor, b.refund_status, b.refund_minor, b.notes, b.created_at
  FROM hire_bookings b JOIN hire_items h ON h.id = b.item_id AND h.user_id = b.user_id LEFT JOIN invoices i ON i.id = b.invoice_id AND i.user_id = b.user_id`;
function toBooking(r: BRow): HireBookingDTO {
  return {
    ...r, qty: Number(r.qty), status: r.status as HireStatus, starts_at: iso(r.starts_at), ends_at: iso(r.ends_at), quote: r.quote ? (parseJson<HirePrice | Record<string, never>>(r.quote, {}) as HirePrice) : null, total_minor: Number(r.total_minor), out_at: isoOrNull(r.out_at), out_reading: r.out_reading === null ? null : Number(r.out_reading),
    out_condition: r.out_condition ? parseJson<Record<string, unknown>>(r.out_condition, {}) : null, in_at: isoOrNull(r.in_at), in_reading: r.in_reading === null ? null : Number(r.in_reading), in_condition: r.in_condition ? parseJson<Record<string, unknown>>(r.in_condition, {}) : null,
    extra_minor: Number(r.extra_minor), damage_minor: Number(r.damage_minor), refund_minor: Number(r.refund_minor ?? 0), created_at: iso(r.created_at),
  };
}
export async function listHireBookings(dataId: string, opts: { status?: string | null; itemId?: string | null; cursor?: Cursor | null; limit?: number } = {}): Promise<HireBookingDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${B_SELECT} WHERE b.user_id = $1`;
  if (opts.status === "open") sql += ` AND b.status IN ('reserved', 'out')`;
  else if (opts.status) { params.push(opts.status); sql += ` AND b.status = $${params.length}`; }
  if (opts.itemId) { params.push(opts.itemId); sql += ` AND b.item_id = $${params.length}`; }
  sql += keysetClause(opts.cursor ?? null, params, { alias: "b." });
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<BRow>(`${sql} ORDER BY ${keysetOrder("b.")} LIMIT $${params.length}`, params)).map(toBooking);
}
export async function getHireBooking(dataId: string, id: string): Promise<HireBookingDTO | null> {
  const r = await queryOne<BRow>(`${B_SELECT} WHERE b.user_id = $1 AND b.id = $2`, [dataId, id]);
  return r ? toBooking(r) : null;
}
async function need(dataId: string, id: string): Promise<HireBookingDTO> {
  const b = await getHireBooking(dataId, id);
  if (!b) throw notFound("Booking");
  return b;
}

/**
 * The start to price from. "Monday 9:00 to Tuesday 9:00" is one day on the customer's clock, also when the clocks
 * change in between; a hire shorter than a day is charged for the hours that really passed.
 */
export function pricingStart(from: Date, to: Date, timezone: string): Date {
  const elapsed = to.getTime() - from.getTime();
  if (elapsed < 23 * 3_600_000) return from;
  const wall = (d: Date): number => {
    const p = zonedParts(d, timezone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  return new Date(to.getTime() - (wall(to) - wall(from)));
}

/** Reserve, then bill the hire and ask for the deposit. */
export async function createHireBooking(dataId: string, input: z.infer<typeof HireBookingInput>, actor: string): Promise<HireBookingDTO> {
  const item = await getHireItem(dataId, input.item_id);
  if (!item || item.status !== "active") throw notFound("Item");
  const from = new Date(input.starts_at);
  const to = new Date(input.ends_at);
  if (from.getTime() < Date.now() - 86_400_000) throw new PropertyError("dates_invalid", "The start is in the past", 422);
  const qty = input.qty ?? 1;
  const price = priceHire(item, pricingStart(from, to, await orgTimezone(dataId)), to, qty);
  if (!price) throw new PropertyError("not_priced", "This item has no rate for that time", 422);
  const contactId = input.contact_id ? (await assertContact(dataId, input.contact_id)).id : await matchOrCreateContact(dataId, { name: input.customer_name, email: input.customer_email, phone: input.customer_phone ?? null, tag: "hire" });
  const id = randomUUID();
  const number = await nextDocNumber(dataId, "hire");
  await withRetry(() =>
    transaction(async (c) => {
      const r = await c.query<{ id: string; product_id: string | null; qty: number; buffer_minutes: number }>(`UPDATE hire_items SET version = version + 1 WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING id, product_id, qty, buffer_minutes`, [item.id, dataId]);
      if (!r.rows[0]) throw notFound("Item");
      const free = await freeUnits(viaClient(c), dataId, { ...r.rows[0], qty: Number(r.rows[0].qty), buffer_minutes: Number(r.rows[0].buffer_minutes) }, from, to);
      if (free < qty) throw new PropertyError("unavailable", free > 0 ? `Only ${free} available for that time` : "Not available for that time", 409, { available: Math.max(0, free) });
      await c.query(
        `INSERT INTO hire_bookings (id, user_id, number, item_id, qty, contact_id, customer_name, customer_email, customer_phone, status, starts_at, ends_at, quote, currency, total_minor, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'reserved',$10,$11,$12,$13,$14,$15,$16)`,
        [id, dataId, number, item.id, qty, contactId, input.customer_name, input.customer_email, input.customer_phone ?? null, from.toISOString(), to.toISOString(), JSON.stringify(price), item.currency, price.total_minor, input.notes ?? null, actor]
      );
    })
  );
  try {
    const due = ymd(from) > ymd(new Date()) ? ymd(from) : ymd(new Date());
    const span = [price.days > 0 ? `${price.days} day${price.days === 1 ? "" : "s"}` : null, price.hours > 0 ? `${price.hours} hour${price.hours === 1 ? "" : "s"}` : null].filter(Boolean).join(" ");
    const inv = await issueInvoice(dataId, { marker: `prop-hire:${id}`, contactId, currency: item.currency, dueDate: due, send: true, notes: `Hire ${number}`, items: [{ description: `Hire of ${item.name}${qty > 1 ? ` × ${qty}` : ""}, ${span}`, qty: 1, unit_minor: price.total_minor, tax_rate_bp: item.tax_bp }] });
    const dep = await ensureDeposit(dataId, { refKind: "hire", refId: id, contactId, currency: item.currency, amountMinor: item.deposit_minor * qty, dueDate: due, label: `Deposit, hire ${number} (${item.name})`, send: true });
    await query(`UPDATE hire_bookings SET invoice_id = $3, deposit_id = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, inv.id, dep?.id ?? null]);
  } catch (err) {
    await cancelReserved(dataId, id).catch(() => undefined);
    throw err;
  }
  void emitEvent(dataId, { type: "hire.reserved", entity: "hire_booking", entityId: id, data: { number, item_id: item.id, qty, starts_at: from.toISOString(), ends_at: to.toISOString(), total_minor: price.total_minor, currency: item.currency, contact_id: contactId } });
  return need(dataId, id);
}

async function cancelReserved(dataId: string, id: string, refundMinor?: number, actor = "system"): Promise<boolean> {
  const rows = await withRetry(() => query<{ invoice_id: string | null }>(`UPDATE hire_bookings SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'reserved' RETURNING invoice_id`, [id, dataId]));
  if (rows.length === 0) return false;
  if (rows[0].invoice_id && !(await voidUnpaid(dataId, rows[0].invoice_id))) await claimRefund(dataId, id, rows[0].invoice_id, refundMinor);
  const dep = await depositFor(dataId, "hire", id);
  if (dep?.invoice_id && dep.received_minor === 0) await voidUnpaid(dataId, dep.invoice_id);
  else if (dep && dep.held_minor > 0) await returnDeposit(dataId, dep, actor);
  return true;
}

/** Decide once what goes back of a paid hire; `finishRefund` can then be repeated until it is done. */
async function claimRefund(dataId: string, id: string, invoiceId: string, refundMinor?: number): Promise<void> {
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv || inv.paid_minor <= 0) return;
  const back = Math.min(inv.paid_minor, refundMinor ?? inv.paid_minor);
  const kept = inv.paid_minor - back;
  const won = await withRetry(() => query(`UPDATE hire_bookings SET refund_status = $3, kept_minor = $4, refund_minor = 0, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND refund_status IS NULL RETURNING id`, [id, dataId, back > 0 ? "refunding" : "none", kept]));
  if (won.length > 0 && back > 0) await finishRefund(dataId, id, { claimed: true });
}

/** How long a worker that took a refund over is left alone to finish it, before another may take it from it. */
const REFUND_LEASE_MS = 15 * 60_000;

/**
 * Refund down to what the business keeps, then close the invoice: void when nothing is kept, a credit note otherwise.
 * Called straight after `claimRefund` won the claim (`claimed`), or later by the sweep for a refund that was
 * interrupted. The sweep must first take a lease on the row with one conditional update, so two workers resuming the
 * same hire cannot both refund: the loser would see its refund come back 0, take that for a part refund and issue a
 * credit note on an invoice the winner is voiding.
 */
export async function finishRefund(dataId: string, id: string, opts: { claimed?: boolean; now?: Date } = {}): Promise<void> {
  const b = await queryOne<{ number: string; invoice_id: string | null; kept_minor: string | null }>(`SELECT number, invoice_id, kept_minor FROM hire_bookings WHERE id = $1 AND user_id = $2 AND refund_status = 'refunding'`, [id, dataId]);
  if (!b) return;
  if (!opts.claimed) {
    const lease = await withRetry(() => query(`UPDATE hire_bookings SET updated_at = NOW() WHERE id = $1 AND user_id = $2 AND refund_status = 'refunding' AND updated_at < $3 RETURNING id`, [id, dataId, new Date((opts.now ?? new Date()).getTime() - REFUND_LEASE_MS).toISOString()]));
    if (lease.length === 0) return;
  }
  const inv = b.invoice_id ? await getInvoice(dataId, b.invoice_id) : null;
  if (!inv) return;
  const kept = Number(b.kept_minor ?? 0);
  const want = Math.max(0, inv.paid_minor - kept);
  const back = want > 0 ? await refundInvoice(dataId, inv.id, want, `Hire ${b.number} cancelled`) : 0;
  const whole = back === want;
  if (whole && kept === 0) await undoSale(dataId, inv.id, inv.items[0]?.tax_rate_bp ?? 0, `Hire ${b.number} cancelled`);
  else if (inv.total_minor > kept) {
    await creditDown(dataId, inv.id, kept, inv.items[0]?.tax_rate_bp ?? 0, `Hire ${b.number} cancelled`).catch((err: unknown) => console.error(`[property] credit note for hire ${id} failed:`, err instanceof Error ? err.message : err));
    await query(`UPDATE invoices SET due_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [inv.id, dataId]);
  }
  await query(`UPDATE hire_bookings SET refund_status = $3, refund_minor = COALESCE(refund_minor, 0) + $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND refund_status = 'refunding'`, [id, dataId, whole ? "refunded" : "failed", back]);
  if (!whole) await notify(dataId, `Refund for hire ${b.number} needs attention`, "The payment did not go back in full. Refund the rest by hand from the invoice.");
}

async function notify(dataId: string, title: string, body: string): Promise<void> {
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, title, body]).catch(() => undefined);
}

/** The deposit of a hire that will not happen: back through the provider, or by hand when it was paid by bank or cash. */
async function returnDeposit(dataId: string, dep: DepositDTO, actor: string): Promise<void> {
  try {
    await releaseDeposit(dataId, dep.id, { kind: "refund", method: "provider", amount_minor: dep.held_minor, note: "Hire cancelled" }, actor);
    const left = await depositFor(dataId, "hire", dep.ref_id);
    if (!left || left.held_minor === 0) return;
  } catch (err) {
    console.warn(`[property] deposit ${dep.id} was not returned automatically:`, err instanceof Error ? err.message : err);
  }
  await notify(dataId, "A hire deposit has to go back", "The hire was cancelled and its deposit could not be returned online. Release it by bank or cash.");
}

export async function runHireAction(dataId: string, id: string, input: HireActionInput, actor: string): Promise<{ booking: HireBookingDTO; deposit: DepositDTO | null }> {
  const b = await need(dataId, id);
  if (input.action === "cancel") {
    if (!(await cancelReserved(dataId, id, input.refund_minor, actor))) throw new PropertyError("conflict", "Only a reserved booking can be cancelled", 409);
  } else if (input.action === "check_out") await checkOut(dataId, b, input, actor);
  else await checkIn(dataId, b, input, actor);
  return { booking: await need(dataId, id), deposit: await depositFor(dataId, "hire", id) };
}

async function checkOut(dataId: string, b: HireBookingDTO, input: Extract<HireActionInput, { action: "check_out" }>, actor: string): Promise<void> {
  const dep = await depositFor(dataId, "hire", b.id);
  if (dep && dep.received_minor < dep.required_minor && !input.skip_deposit) throw new PropertyError("deposit_due", "The deposit has not been paid yet", 409, { required_minor: dep.required_minor, received_minor: dep.received_minor });
  const item = await getHireItem(dataId, b.item_id);
  if (!item) throw notFound("Item");
  if (item.usage_unit && input.reading != null && input.reading < item.current_reading) throw new PropertyError("reading_invalid", `The last reading was ${item.current_reading}`, 422);
  const moved = await withRetry(() => query(`UPDATE hire_bookings SET status = 'out', out_at = NOW(), out_reading = $3, out_condition = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'reserved' RETURNING id`, [b.id, dataId, input.reading ?? null, JSON.stringify({ ...input.condition, by: actor })]));
  if (moved.length === 0) throw new PropertyError("conflict", "This booking is not waiting to go out", 409);
  if (item.product_id) {
    try {
      const { checkoutEquipment } = await import("@/lib/inventory/stock");
      const co = await checkoutEquipment(dataId, { product_id: item.product_id, qty: b.qty, checked_out_to: b.customer_name, ref_kind: "hire", ref_id: b.id, due_back_at: b.ends_at }, actor);
      await query(`UPDATE hire_bookings SET checkout_id = $3 WHERE id = $1 AND user_id = $2`, [b.id, dataId, co.id]);
    } catch (err) {
      await query(`UPDATE hire_bookings SET status = 'reserved', out_at = NULL, out_reading = NULL, out_condition = NULL WHERE id = $1 AND user_id = $2 AND status = 'out' AND checkout_id IS NULL`, [b.id, dataId]).catch(() => undefined);
      throw err;
    }
  }
  if (input.reading != null) await query(`UPDATE hire_items SET current_reading = GREATEST(current_reading, $3), updated_at = NOW() WHERE id = $1 AND user_id = $2`, [b.item_id, dataId, input.reading]);
}

async function checkIn(dataId: string, b: HireBookingDTO, input: Extract<HireActionInput, { action: "check_in" }>, actor: string): Promise<void> {
  const item = await getHireItem(dataId, b.item_id);
  if (!item) throw notFound("Item");
  if (input.reading != null && b.out_reading !== null && input.reading < b.out_reading) throw new PropertyError("reading_invalid", `It went out at ${b.out_reading}`, 422);
  if (item.usage_unit && b.out_reading !== null && input.reading == null) throw new PropertyError("reading_required", "Enter the reading", 422);
  const now = new Date();
  const used = input.reading != null && b.out_reading !== null ? input.reading - b.out_reading : null;
  const x = hireExtras(item, { starts_at: pricingStart(new Date(b.starts_at), new Date(b.ends_at), await orgTimezone(dataId)), ends_at: new Date(b.ends_at), returned_at: now, used, qty: b.qty });
  const damage = input.damage_minor ?? 0;
  const moved = await withRetry(() =>
    query<{ checkout_id: string | null }>(`UPDATE hire_bookings SET status = 'returned', in_at = $3, in_reading = $4, in_condition = $5, extra_minor = $6, damage_minor = $7, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'out' RETURNING checkout_id`, [b.id, dataId, now.toISOString(), input.reading ?? null, JSON.stringify({ ...input.condition, damage_note: input.damage_note ?? null, by: actor }), x.overage_minor + x.late_minor, damage])
  );
  if (moved.length === 0) throw new PropertyError("conflict", "This booking is not out", 409);
  if (moved[0].checkout_id) {
    const { checkinEquipment } = await import("@/lib/inventory/stock");
    await checkinEquipment(dataId, moved[0].checkout_id, actor);
  }
  if (input.reading != null) await query(`UPDATE hire_items SET current_reading = GREATEST(current_reading, $3), updated_at = NOW() WHERE id = $1 AND user_id = $2`, [b.item_id, dataId, input.reading]);
  const lines: LineItem[] = [];
  if (x.overage_minor > 0) lines.push({ description: `Extra ${item.usage_unit ?? "use"}: ${x.overage_units}`, qty: 1, unit_minor: x.overage_minor, tax_rate_bp: item.tax_bp });
  if (x.late_minor > 0) lines.push({ description: `Late return: ${x.late_hours} hour${x.late_hours === 1 ? "" : "s"}`, qty: 1, unit_minor: x.late_minor, tax_rate_bp: item.tax_bp });
  if (damage > 0) lines.push({ description: `Damage${input.damage_note ? `: ${input.damage_note}` : ""}`.slice(0, 500), qty: 1, unit_minor: damage, tax_rate_bp: 0 });
  if (lines.length > 0) await finalInvoice(dataId, b, lines, now);
  void emitEvent(dataId, { type: "hire.returned", entity: "hire_booking", entityId: b.id, data: { number: b.number, item_id: b.item_id, extra_minor: x.overage_minor + x.late_minor, damage_minor: damage, currency: b.currency, contact_id: b.contact_id } });
}

async function finalInvoice(dataId: string, b: Pick<HireBookingDTO, "id" | "number" | "contact_id" | "currency">, lines: LineItem[], now: Date): Promise<void> {
  const inv = await issueInvoice(dataId, { marker: `prop-hire-final:${b.id}`, contactId: b.contact_id, currency: b.currency, dueDate: ymd(now), send: true, notes: `Hire ${b.number}`, items: lines });
  await query(`UPDATE hire_bookings SET final_invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [b.id, dataId, inv.id]);
}

/** Cron: returns whose extras were not billed and cancellations whose refund was interrupted. */
export async function resumeHires(now: Date = new Date(), limit = 50): Promise<{ billed: number; refunds: number }> {
  const out = { billed: 0, refunds: 0 };
  const before = new Date(now.getTime() - 15 * 60_000).toISOString();
  const open = await query<{ id: string; user_id: string; status: string }>(
    `SELECT id, user_id, status FROM hire_bookings WHERE updated_at < $1 AND ((status = 'returned' AND final_invoice_id IS NULL AND extra_minor + damage_minor > 0) OR (status = 'cancelled' AND refund_status = 'refunding')) ORDER BY updated_at ASC LIMIT $2`,
    [before, limit]
  );
  for (const r of open) {
    try {
      if (r.status === "cancelled") {
        await finishRefund(r.user_id, r.id, { now });
        out.refunds++;
        continue;
      }
      const b = await need(r.user_id, r.id);
      const item = await getHireItem(r.user_id, b.item_id);
      const lines: LineItem[] = [];
      if (b.extra_minor > 0) lines.push({ description: "Extra use and late return", qty: 1, unit_minor: b.extra_minor, tax_rate_bp: item?.tax_bp ?? 0 });
      if (b.damage_minor > 0) lines.push({ description: "Damage", qty: 1, unit_minor: b.damage_minor, tax_rate_bp: 0 });
      await finalInvoice(r.user_id, b, lines, now);
      out.billed++;
    } catch (err) {
      console.error(`[property] hire ${r.id} could not be finished:`, err instanceof Error ? err.message : err);
      await query(`UPDATE hire_bookings SET updated_at = NOW() WHERE id = $1`, [r.id]).catch(() => undefined);
    }
  }
  return out;
}

import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { appOrigin, issueShareToken, resolveShareToken } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { formatMoney, parseItems, type LineItem } from "@/lib/money/items";
import { parseBreakdown, type TaxBreakdownRow } from "@/lib/money/tax";
import { getInvoice, listPayments, recomputeInvoiceStatus, voidInvoice, type PaymentRow } from "@/lib/money/invoices";
import { refundPayment, settleOldStoreCredit } from "@/lib/money/credit-notes";
import type { OrderFollowUp } from "@/lib/payments/refund-followup";
import { consumeForOrder, releaseForOrder } from "@/lib/inventory/stock";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { canTransition, formatAddress, ORDER_STATUS_LABEL, parseShippingAddress, type OrderStatus, type ShippingAddress } from "./pure";
import { getStorefront } from "./settings";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { formatMoney as formatLocaleMoney } from "@/lib/i18n/format";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import type { I18nBundle } from "@/lib/i18n/public";
import type { Locale } from "@/lib/i18n/core";

/**
 * Storefront orders. An order is always backed by an invoice (status sent,
 * due now) so accounting, statements and the payment providers see it like
 * any other receivable; payment flows through the invoice and comes back via
 * `markOrderPaidForInvoice` (called from recomputeInvoiceStatus).
 *
 *   pending_payment → paid → fulfilled
 *   pending_payment → cancelled            (reservation released, invoice voided)
 *   paid | fulfilled → refunded            (cancel with refund through the provider)
 */

export interface OrderRow {
  id: string;
  user_id: string;
  number: string;
  status: OrderStatus;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  shipping_address: string | null;
  items: string | null;
  subtotal_minor: string | number;
  tax_minor: string | number;
  shipping_minor: string | number;
  total_minor: string | number;
  currency: string;
  tax_breakdown: string | null;
  contact_id: string | null;
  invoice_id: string | null;
  cart_id: string | null;
  payment_ref: string | null;
  consent_marketing: boolean;
  notes: string | null;
  paid_at: string | Date | null;
  fulfilled_at: string | Date | null;
  cancelled_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface OrderDTO {
  id: string;
  number: string;
  status: OrderStatus;
  status_label: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  shipping_address: ShippingAddress | null;
  items: LineItem[];
  subtotal_minor: number;
  tax_minor: number;
  shipping_minor: number;
  total_minor: number;
  currency: string;
  tax_breakdown: TaxBreakdownRow[];
  contact_id: string | null;
  invoice_id: string | null;
  payment_ref: string | null;
  consent_marketing: boolean;
  notes: string | null;
  paid_at: string | null;
  fulfilled_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

const COLS =
  "id, user_id, number, status, customer_name, customer_email, customer_phone, shipping_address, items, subtotal_minor, tax_minor, shipping_minor, total_minor, currency, tax_breakdown, contact_id, invoice_id, cart_id, payment_ref, consent_marketing, notes, paid_at, fulfilled_at, cancelled_at, created_at, updated_at";

const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

export function toOrderDTO(r: OrderRow): OrderDTO {
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    status_label: ORDER_STATUS_LABEL[r.status] ?? r.status,
    customer_name: r.customer_name,
    customer_email: r.customer_email,
    customer_phone: r.customer_phone,
    shipping_address: parseShippingAddress(r.shipping_address),
    items: parseItems(r.items),
    subtotal_minor: Number(r.subtotal_minor),
    tax_minor: Number(r.tax_minor),
    shipping_minor: Number(r.shipping_minor),
    total_minor: Number(r.total_minor),
    currency: r.currency,
    tax_breakdown: parseBreakdown(r.tax_breakdown),
    contact_id: r.contact_id,
    invoice_id: r.invoice_id,
    payment_ref: r.payment_ref,
    consent_marketing: Boolean(r.consent_marketing),
    notes: r.notes,
    paid_at: iso(r.paid_at),
    fulfilled_at: iso(r.fulfilled_at),
    cancelled_at: iso(r.cancelled_at),
    created_at: iso(r.created_at) ?? "",
    updated_at: iso(r.updated_at) ?? "",
  };
}

/** What the customer sees on the public status page: no internal ids. */
export interface PublicOrder {
  number: string;
  status: OrderStatus;
  status_label: string;
  customer_name: string;
  customer_email: string;
  shipping_address: ShippingAddress | null;
  shipping_text: string;
  items: Array<{ description: string; qty: number; unit_minor: number; line_minor: number }>;
  subtotal_minor: number;
  tax_minor: number;
  shipping_minor: number;
  total_minor: number;
  currency: string;
  notes: string | null;
  paid_at: string | null;
  fulfilled_at: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export function toPublicOrder(o: OrderDTO): PublicOrder {
  return {
    number: o.number,
    status: o.status,
    status_label: o.status_label,
    customer_name: o.customer_name,
    customer_email: o.customer_email,
    shipping_address: o.shipping_address,
    shipping_text: formatAddress(o.shipping_address),
    items: o.items.map((i) => ({ description: i.description, qty: i.qty, unit_minor: i.unit_minor, line_minor: Math.round(i.qty * i.unit_minor) })),
    subtotal_minor: o.subtotal_minor,
    tax_minor: o.tax_minor,
    shipping_minor: o.shipping_minor,
    total_minor: o.total_minor,
    currency: o.currency,
    notes: o.notes,
    paid_at: o.paid_at,
    fulfilled_at: o.fulfilled_at,
    cancelled_at: o.cancelled_at,
    created_at: o.created_at,
  };
}

/* ── reads ───────────────────────────────────────────────────────────────── */

export interface ListOrdersOpts {
  status?: OrderStatus | null;
  q?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listOrders(dataId: string, opts: ListOrdersOpts = {}): Promise<OrderDTO[]> {
  if (!(await tableExists("orders"))) return [];
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM orders WHERE user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND status = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(`%${opts.q.trim().toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 100)}%`);
    sql += ` AND (lower(number) LIKE $${params.length} OR lower(customer_email) LIKE $${params.length} OR lower(customer_name) LIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 500));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  return (await query<OrderRow>(sql, params)).map(toOrderDTO);
}

export async function getOrder(dataId: string, id: string): Promise<OrderDTO | null> {
  const row = await queryOne<OrderRow>(`SELECT ${COLS} FROM orders WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return row ? toOrderDTO(row) : null;
}

export async function getOrderByInvoice(dataId: string, invoiceId: string): Promise<OrderDTO | null> {
  const row = await queryOne<OrderRow>(`SELECT ${COLS} FROM orders WHERE invoice_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`, [invoiceId, dataId]);
  return row ? toOrderDTO(row) : null;
}

export interface OrderCounts {
  pending_payment: number;
  paid: number;
  fulfilled: number;
  cancelled: number;
  refunded: number;
}

export async function orderCounts(dataId: string): Promise<OrderCounts> {
  const out: OrderCounts = { pending_payment: 0, paid: 0, fulfilled: 0, cancelled: 0, refunded: 0 };
  if (!(await tableExists("orders"))) return out;
  const rows = await query<{ status: OrderStatus; n: string | number }>(`SELECT status, COUNT(*) AS n FROM orders WHERE user_id = $1 GROUP BY status`, [dataId]);
  for (const r of rows) if (r.status in out) out[r.status] = Number(r.n);
  return out;
}

/* ── create ──────────────────────────────────────────────────────────────── */

export interface CreateOrderInput {
  customer_name: string;
  customer_email: string;
  customer_phone?: string | null;
  shipping_address?: ShippingAddress | null;
  items: LineItem[];
  subtotal_minor: number;
  tax_minor: number;
  shipping_minor: number;
  total_minor: number;
  currency: string;
  tax_breakdown: TaxBreakdownRow[];
  contact_id?: string | null;
  cart_id?: string | null;
  consent_marketing: boolean;
  notes?: string | null;
}

/** Insert a pending order with the next ORD number. Stock/invoice linking happens in checkout.ts. */
export async function insertOrder(dataId: string, input: CreateOrderInput): Promise<OrderDTO> {
  const id = randomUUID();
  const number = await nextDocNumber(dataId, "order");
  await query(
    `INSERT INTO orders (id, user_id, number, status, customer_name, customer_email, customer_phone, shipping_address, items, subtotal_minor, tax_minor, shipping_minor, total_minor,
       currency, tax_breakdown, contact_id, cart_id, consent_marketing, notes, auto_expire)
     VALUES ($1, $2, $3, 'pending_payment', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, TRUE)`,
    [
      id, dataId, number, input.customer_name.trim().slice(0, 200), input.customer_email.trim().toLowerCase(), input.customer_phone?.trim() || null,
      input.shipping_address ? JSON.stringify(input.shipping_address) : null, JSON.stringify(input.items), input.subtotal_minor, input.tax_minor, input.shipping_minor, input.total_minor,
      input.currency.toUpperCase(), JSON.stringify(input.tax_breakdown), input.contact_id ?? null, input.cart_id ?? null, input.consent_marketing, input.notes?.trim() || null,
    ]
  );
  const o = await getOrder(dataId, id);
  if (!o) throw new Error("Order vanished after insert");
  return o;
}

export async function linkOrderInvoice(dataId: string, orderId: string, invoiceId: string): Promise<void> {
  await query(`UPDATE orders SET invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [orderId, dataId, invoiceId]);
}

export async function deleteUnfinishedOrder(dataId: string, orderId: string): Promise<void> {
  await query(`DELETE FROM orders WHERE id = $1 AND user_id = $2 AND status = 'pending_payment' AND invoice_id IS NULL`, [orderId, dataId]);
}

/* ── public link ─────────────────────────────────────────────────────────── */

/** Recipient-bound status link: /shop/<slug>/order/<token>. */
export async function issueOrderLink(dataId: string, order: OrderDTO, ttlDays = 90): Promise<{ token: string; url: string; path: string }> {
  const sf = await getStorefront(dataId);
  const share = await issueShareToken(dataId, "order", order.id, ttlDays, { recipient: order.customer_email });
  const path = `/shop/${encodeURIComponent(sf.slug)}/order/${share.token}`;
  return { token: share.token, path, url: `${appOrigin()}${path}` };
}

/** Resolve a public order token for an org; null when unknown/expired or belonging to another org. */
export async function resolveOrderToken(dataId: string, token: string): Promise<OrderDTO | null> {
  const share = await resolveShareToken("order", token);
  if (!share || share.user_id !== dataId) return null;
  return getOrder(dataId, share.entity_id);
}

/* ── transitions ─────────────────────────────────────────────────────────── */

async function setStatus(dataId: string, id: string, from: OrderStatus, to: OrderStatus, extra: Record<string, unknown> = {}): Promise<boolean> {
  const sets = ["status = $4", "updated_at = NOW()"];
  const params: unknown[] = [id, dataId, from, to];
  for (const [k, v] of Object.entries(extra)) {
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE orders SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2 AND status = $3 RETURNING id`, params));
  return rows.length > 0;
}

/** Online shop orders only: event ticket orders (they have a sales channel) settle late money themselves. */
async function reopenCancelledOrder(dataId: string, id: string, paidAt: string, paymentRef: string | null): Promise<boolean> {
  const rows = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE orders SET status = 'paid', paid_at = $3, payment_ref = $4, cancelled_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'cancelled' AND channel IS NULL RETURNING id`,
      [id, dataId, paidAt, paymentRef]
    )
  );
  return rows.length > 0;
}

async function shopName(dataId: string, locale: Locale = "en"): Promise<string> {
  const sf = await getStorefront(dataId);
  if (sf.title) return sf.title;
  const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]).catch(() => null);
  return org?.name ?? emailText("email.notify.shopFallback", locale);
}

/** Amount inside a customer email: the legacy formatter for English, else the recipient's locale (same minor-unit maths). */
function moneyFor(minor: number, currency: string, i18n?: Pick<I18nBundle, "locale" | "tag">): string {
  if (!i18n || i18n.locale === "en") return formatMoney(minor, currency);
  return formatLocaleMoney(minor, currency, i18n.tag);
}

function itemLines(o: OrderDTO, i18n?: Pick<I18nBundle, "locale" | "tag">): string {
  return o.items.map((i) => `  ${i.qty} × ${i.description} — ${moneyFor(Math.round(i.qty * i.unit_minor), o.currency, i18n)}`).join("\n");
}

/** Recipient language for an order's customer: the linked contact, else a contact with the order email. */
function orderI18n(dataId: string, o: OrderDTO): Promise<I18nBundle> {
  return getRecipientI18n(dataId, { contactId: o.contact_id, email: o.customer_email });
}

/**
 * Called from recomputeInvoiceStatus when an invoice flips to paid. Consumes
 * stock against the order reservation, marks the order paid and emails the
 * confirmation. Safe to call for invoices that have no order (no-op).
 */
export async function markOrderPaidForInvoice(dataId: string, invoiceId: string): Promise<OrderDTO | null> {
  if (!(await tableExists("orders"))) return null;
  const order = await getOrderByInvoice(dataId, invoiceId);
  if (!order || (order.status !== "pending_payment" && order.status !== "cancelled")) return order;
  // A payment can land while the order is being cancelled (hold ran out, or staff pressed cancel). The invoice then
  // refuses to be voided, so the money is in: the order comes back as paid instead of staying cancelled.
  const invoiceIsPaid = async () => (await getInvoice(dataId, invoiceId))?.status === "paid";
  if (order.status === "cancelled" && !(await invoiceIsPaid())) return order;
  const payments = await listPayments(invoiceId).catch(() => [] as PaymentRow[]);
  const succeeded = payments.filter((p) => p.status === "succeeded").pop();
  const paidAt = new Date().toISOString();
  const ref = succeeded?.provider_ref ?? null;
  let moved = order.status === "pending_payment" && (await setStatus(dataId, order.id, "pending_payment", "paid", { paid_at: paidAt, payment_ref: ref }));
  if (!moved) moved = (await invoiceIsPaid()) && (await reopenCancelledOrder(dataId, order.id, paidAt, ref));
  if (!moved) return getOrder(dataId, order.id);
  try {
    await consumeForOrder(dataId, order.id, invoiceId, order.items);
  } catch (err) {
    console.error(`[orders] stock consumption failed for ${order.id}:`, err);
  }
  const fresh = (await getOrder(dataId, order.id)) ?? order;
  void emitEvent(dataId, { type: "order.paid", entity: "order", entityId: order.id, data: { number: order.number, total_minor: order.total_minor, currency: order.currency, customer_email: order.customer_email, contact_id: order.contact_id, invoice_id: invoiceId } });
  try {
    const i18n = await orderI18n(dataId, fresh);
    const from = await shopName(dataId, i18n.locale);
    const link = await issueOrderLink(dataId, fresh);
    const msg = renderEmail("orderConfirmed", i18n.locale, {
      number: fresh.number,
      shop: from,
      name: fresh.customer_name,
      total: moneyFor(fresh.total_minor, fresh.currency, i18n),
      items: itemLines(fresh, i18n),
      delivery: fresh.shipping_address
        ? emailText("email.orderConfirmed.shipping", i18n.locale, { address: formatAddress(fresh.shipping_address) })
        : emailText("email.orderConfirmed.collection", i18n.locale),
      url: link.url,
    });
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: fresh.customer_email,
      subject: msg.subject,
      body: msg.body,
      data: { kind: "order_confirmation", category: "orders", order_id: fresh.id, number: fresh.number, url: link.url, locale: i18n.locale },
    });
  } catch (err) {
    console.error(`[orders] confirmation email failed for ${order.id}:`, err);
  }
  return fresh;
}

export async function fulfillOrder(dataId: string, id: string, actorId?: string | null, opts: { notify?: boolean } = {}): Promise<OrderDTO> {
  const order = await getOrder(dataId, id);
  if (!order) throw new Error("Order not found");
  if (order.status === "fulfilled") return order;
  if (!canTransition(order.status, "fulfilled")) throw new Error(`Order is ${order.status_label.toLowerCase()} and cannot be fulfilled`);
  const moved = await setStatus(dataId, id, order.status, "fulfilled", { fulfilled_at: new Date().toISOString() });
  if (!moved) throw new Error("Order changed while fulfilling; reload and try again");
  const fresh = (await getOrder(dataId, id)) ?? order;
  void emitEvent(dataId, { type: "order.fulfilled", entity: "order", entityId: id, data: { number: order.number, customer_email: order.customer_email, contact_id: order.contact_id, actor: actorId ?? null } });
  if (opts.notify === false) return fresh; // shipping lane sends its own dispatch email with the tracking link
  try {
    const i18n = await orderI18n(dataId, fresh);
    const from = await shopName(dataId, i18n.locale);
    const link = await issueOrderLink(dataId, fresh);
    const msg = renderEmail("orderFulfilled", i18n.locale, {
      number: fresh.number,
      shop: from,
      name: fresh.customer_name,
      status: fresh.shipping_address
        ? emailText("email.orderFulfilled.shipping", i18n.locale, { address: formatAddress(fresh.shipping_address) })
        : emailText("email.orderFulfilled.collection", i18n.locale),
      items: itemLines(fresh, i18n),
      url: link.url,
    });
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: fresh.customer_email,
      subject: msg.subject,
      body: msg.body,
      data: { kind: "order_fulfilled", category: "orders", order_id: fresh.id, number: fresh.number, url: link.url, locale: i18n.locale },
    });
  } catch (err) {
    console.error(`[orders] fulfilment email failed for ${id}:`, err);
  }
  return fresh;
}

/** Undo a mistaken fulfilment: fulfilled → paid. Refunded/cancelled orders cannot be reopened. */
export async function unfulfillOrder(dataId: string, id: string, actorId?: string | null): Promise<OrderDTO> {
  const order = await getOrder(dataId, id);
  if (!order) throw new Error("Order not found");
  if (order.status === "paid") return order;
  if (order.status !== "fulfilled") throw new Error(`Order is ${order.status_label.toLowerCase()} and cannot be marked unfulfilled`);
  const moved = await setStatus(dataId, id, "fulfilled", "paid", { fulfilled_at: null });
  if (!moved) throw new Error("Order changed while updating; reload and try again");
  const fresh = (await getOrder(dataId, id)) ?? order;
  void emitEvent(dataId, { type: "order.unfulfilled", entity: "order", entityId: id, data: { number: order.number, customer_email: order.customer_email, contact_id: order.contact_id, actor: actorId ?? null } });
  return fresh;
}

/**
 * Everything that follows an unpaid order being marked cancelled: the stock reservation goes back, voucher uses and
 * points are returned, gift card money applied to it is restored and the invoice is voided (so nothing stays due).
 * Callers claim the status change first (conditional UPDATE), so this runs once per order; each step is idempotent.
 * Returns the number of products whose reservation was released.
 */
export async function finishUnpaidCancel(dataId: string, order: Pick<OrderDTO, "id" | "invoice_id" | "contact_id">, note = "Order cancelled"): Promise<number> {
  const id = order.id;
  // Money that arrived between the cancellation claim and here is kept: nothing is released, restored or voided.
  if (order.invoice_id && (await getInvoice(dataId, order.invoice_id).catch(() => null))?.status === "paid") {
    if ((await markOrderPaidForInvoice(dataId, order.invoice_id))?.status === "paid") return 0;
  }
  const released = (await releaseForOrder(dataId, id, note)).length;
  // Voucher uses and redeemed points go back, so abandoned checkouts cannot exhaust a capped code or strand a member's points.
  await import("@/lib/engagement/discounts").then((m) => m.releaseOrderDiscounts(dataId, id, order.contact_id)).catch(() => undefined);
  if (order.invoice_id) {
    // A partially gift-card-paid checkout leaves the card debited: put each applied amount back (idempotent per ledger entry).
    const invId = order.invoice_id;
    await (async () => {
      const gc = await query<{ provider_ref: string | null; amount_minor: string | number; refunded_minor: string | number | null }>(`SELECT provider_ref, amount_minor, refunded_minor FROM invoice_payments WHERE invoice_id = $1 AND provider = 'gift_card' AND status = 'succeeded'`, [invId]).catch(() => []);
      if (gc.length === 0) return;
      const { returnToCard } = await import("@/lib/engagement/giftcards");
      for (const p of gc) {
        // Part of it may have gone back to the card before: only the rest is still owed.
        const left = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
        if (!p.provider_ref || left <= 0) continue;
        const led = await queryOne<{ gift_card_id: string }>(`SELECT gift_card_id FROM gift_card_ledger WHERE id = $1 AND user_id = $2`, [p.provider_ref, dataId]);
        if (!led) continue;
        try {
          await returnToCard(dataId, led.gift_card_id, left, { refKind: "order_cancel", refId: `${invId}:${p.provider_ref}` }, { contactId: order.contact_id, orderId: id });
          // The payment row must say the money went back, or the invoice and the books keep treating it as received.
          await query(`UPDATE invoice_payments SET refunded_minor = amount_minor, refunded_at = NOW() WHERE invoice_id = $1 AND provider = 'gift_card' AND provider_ref = $2 AND status = 'succeeded'`, [invId, p.provider_ref]);
        } catch (err) {
          console.error(`[orders] gift card restore failed for ${id}:`, err);
        }
      }
      await recomputeInvoiceStatus(invId).catch(() => undefined);
    })();
    await voidInvoice(dataId, invId).catch((err) => console.error(`[orders] void invoice failed for ${id}:`, err));
  }
  return released;
}

export interface CancelResult {
  order: OrderDTO;
  released: number;
  refunded_minor: number;
}

/**
 * Cancel an order. Pending: release the reservation and void the invoice.
 * Paid/fulfilled: refund every succeeded payment through its provider (the
 * order ends `refunded`); stock already consumed is received back only when
 * `restock` is set (goods never left or came back).
 */
export async function cancelOrder(dataId: string, id: string, opts: { reason?: string | null; restock?: boolean; actorId?: string | null } = {}): Promise<CancelResult> {
  const order = await getOrder(dataId, id);
  if (!order) throw new Error("Order not found");
  if (order.status === "cancelled" || order.status === "refunded") return { order, released: 0, refunded_minor: 0 };
  let refunded = 0;
  let released = 0;
  if (order.status === "pending_payment") {
    const moved = await setStatus(dataId, id, "pending_payment", "cancelled", { cancelled_at: new Date().toISOString() });
    if (!moved) throw new Error("Order changed while cancelling; reload and try again");
    released = await finishUnpaidCancel(dataId, order);
    if ((await getOrder(dataId, id))?.status === "paid") throw new Error("The payment for this order arrived while it was being cancelled, so it stays paid. Cancel it again to refund it.");
  } else {
    if (!canTransition(order.status, "refunded")) throw new Error(`Order is ${order.status_label.toLowerCase()} and cannot be cancelled`);
    refunded = await refundOrder(dataId, order, { reason: opts.reason ?? "Order cancelled", cancel: { reason: opts.reason ?? null, restock: opts.restock ?? false, actor: opts.actorId ?? null } });
    // A full refund already moved the order to `refunded`; otherwise close it here.
    const after = (await getOrder(dataId, id)) ?? order;
    if (after.status !== "refunded") {
      const moved = await setStatus(dataId, id, after.status, "refunded", { cancelled_at: new Date().toISOString() });
      if (!moved) throw new Error("Order changed while cancelling; reload and try again");
    }
    if (opts.restock) {
      // Only what actually left the shelf for this order, less what a return already put back, at the place it left from.
      const { restockSoldGoods } = await import("@/lib/inventory/restock");
      await restockSoldGoods(dataId, { invoiceId: order.invoice_id, orderId: id, ref: { kind: "order", id }, actorId: opts.actorId ?? null, note: "Order cancelled: restocked" }).catch((err) => console.error(`[orders] restock failed for ${id}:`, err));
    }
  }
  await unwindTickets(dataId, id);
  const fresh = (await getOrder(dataId, id)) ?? order;
  void emitEvent(dataId, { type: "order.cancelled", entity: "order", entityId: id, data: { number: order.number, previous_status: order.status, refunded_minor: refunded, released, reason: opts.reason ?? null, customer_email: order.customer_email, contact_id: order.contact_id } });
  return { order: fresh, released, refunded_minor: refunded };
}

/** Refund up to `amount_minor` (default: everything refundable) across the linked invoice's payments via the existing refund path. */
export async function refundOrder(dataId: string, order: OrderDTO, opts: { amount_minor?: number | null; reason?: string | null; onSent?: () => void; returned?: LineItem[]; /** Set when the caller deals with the tickets itself (one ticket refunded). */ keepTickets?: boolean; /** Set by cancelOrder, so that a cancellation that is cut off is finished as one. */ cancel?: OrderFollowUp["cancel"] } = {}): Promise<number> {
  if (!order.invoice_id) throw new Error("Order has no invoice to refund");
  const inv = await getInvoice(dataId, order.invoice_id);
  if (!inv) throw new Error("Invoice not found");
  await settleOldStoreCredit(dataId, inv.id);
  const payments = (await listPayments(inv.id)).filter((p) => p.status === "succeeded");
  let remaining = opts.amount_minor ?? payments.reduce((s, p) => s + Number(p.amount_minor) - Number(p.refunded_minor ?? 0), 0);
  if (!Number.isInteger(remaining) || remaining <= 0) return 0;
  // Refused as a whole: a gift card from this sale that was already spent must not stop the refund half way.
  const { soldCardsOf, cardValueToTake } = await import("@/lib/engagement/sold-cards");
  const received = payments.reduce((s, p) => s + Number(p.amount_minor) - Number(p.refunded_minor ?? 0), 0);
  cardValueToTake(await soldCardsOf(dataId, inv.id), received, Math.min(remaining, received), inv.currency);
  let done = 0;
  for (const p of payments) {
    if (remaining <= 0) break;
    const refundable = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
    if (refundable <= 0) continue;
    const amount = Math.min(refundable, remaining);
    // The order is only closed with the last payment of this refund.
    const last = amount === remaining;
    await refundPayment(dataId, inv.id, { paymentId: p.id, amount_minor: amount, reason: opts.reason ?? null }, { onSent: opts.onSent, returned: opts.returned, order: last ? { id: order.id, keep_tickets: opts.keepTickets, cancel: opts.cancel } : undefined });
    remaining -= amount;
    done += amount;
  }
  if (done > 0 && (await closeIfFullyRefunded(dataId, order.id, inv.id)) && !opts.keepTickets) await unwindTickets(dataId, order.id);
  return done;
}

/** A full refund (in money or store credit) closes the order; a partial one leaves it where it is. True when it closed. */
export async function closeIfFullyRefunded(dataId: string, orderId: string, invoiceId: string): Promise<boolean> {
  const fresh = await getOrder(dataId, orderId);
  const totalRefunded = (await listPayments(invoiceId)).reduce((s, p) => s + Number(p.refunded_minor ?? 0), 0);
  if (!fresh || totalRefunded < fresh.total_minor || !canTransition(fresh.status, "refunded")) return false;
  return setStatus(dataId, orderId, fresh.status, "refunded", { cancelled_at: new Date().toISOString() });
}

/**
 * What a refund for an order does to the order once the money is back. Safe to run again. `cutOff` when the request that
 * started it is gone: a cancellation is then finished here (restock included), but only if no money is left that it would
 * still send. While cancelOrder is running it does all of that itself.
 */
export async function finishOrderRefund(dataId: string, invoiceId: string, work: OrderFollowUp, cutOff: boolean): Promise<void> {
  if (work.cancel) {
    if (!cutOff) return;
    const left = (await listPayments(invoiceId)).reduce((s, p) => s + (p.status === "succeeded" ? Number(p.amount_minor) - Number(p.refunded_minor ?? 0) : 0), 0);
    if (left > 0) return;
    await cancelOrder(dataId, work.id, { reason: work.cancel.reason, restock: work.cancel.restock, actorId: work.cancel.actor });
  }
  await closeIfFullyRefunded(dataId, work.id, invoiceId);
  if (!work.keep_tickets && (await getOrder(dataId, work.id))?.status === "refunded") await unwindTickets(dataId, work.id);
}

/** A ticket order that is cancelled or fully refunded also gives its seats back and voids its tickets. */
async function unwindTickets(dataId: string, orderId: string): Promise<void> {
  const row = await queryOne<{ channel: string | null }>(`SELECT channel FROM orders WHERE id = $1 AND user_id = $2`, [orderId, dataId]).catch(() => null);
  if (row?.channel !== "events") return;
  const { unwindTicketOrder } = await import("@/lib/ticketing/unwind");
  await unwindTicketOrder(dataId, orderId);
}

import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { createInvoice, createPayLink } from "@/lib/money/invoices";
import { canTakePayments } from "@/lib/payments/resolve";
import { resolveDocumentTotals } from "@/lib/money/tax-rates";
import type { LineItem } from "@/lib/money/items";
import { emailText } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { recordConsent, type ConsentEvidence } from "@/lib/privacy/consent";
import { deleteUnfinishedOrder, getOrder, insertOrder, linkOrderInvoice, type OrderDTO } from "@/lib/storefront/orders";
import { claimFreeHold, claimHoldForOrder, convertHold, getHoldByToken, getHoldForOrder, releaseHold, retakeLapsedHold, unclaimHold } from "./holds";
import { attendeeTag, missingAnswers, PAYMENT_HOLD_MINUTES, seatHolders, type EventDTO, type TicketCheckoutInput } from "./pure";
import { freeOrderMailAllowed } from "./mail-limits";
import { ticketMail } from "./messages";
import { TicketingError } from "./store";
import { issueOrderTicketsLink, issueTicketsForOrder, tagContact } from "./tickets";

/**
 * Checkout: hold → order (channel 'events') + ticket_order_lines + invoice
 * (sent, due now) → pay link through the existing payments pipeline. Free
 * orders skip the invoice and are paid on the spot. Payment comes back via
 * `onPaidForTicketing` (called from recomputeInvoiceStatus before the
 * storefront hook), which converts the hold and issues the tickets.
 */

export const EVENTS_CHANNEL = "events";

export interface TicketCheckoutResult {
  order: OrderDTO;
  /** Provider checkout (null when nothing is due). */
  pay_url: string | null;
  /** Buyer's link to every seat of the order (/tickets/<token>). */
  tickets_url: string;
  tickets_token: string;
}

async function matchOrCreateContact(dataId: string, input: { name: string; email: string; phone?: string | null }): Promise<{ id: string; created: boolean } | null> {
  try {
    const existing = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, input.email]);
    if (existing) return { id: existing.id, created: false };
    const id = randomUUID();
    await query(
      `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact) VALUES ($1, $2, 'general', $3, $4, $5, '["events"]', 'customer', NULL, NOW())`,
      [id, dataId, input.name.trim().slice(0, 200), input.email, input.phone?.trim() || null]
    );
    void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "events" } });
    return { id, created: true };
  } catch (err) {
    console.error("[ticketing] contact match failed:", err);
    return null;
  }
}

export async function checkoutHold(dataId: string, event: EventDTO, input: TicketCheckoutInput, evidence: ConsentEvidence = {}): Promise<TicketCheckoutResult> {
  const hold = await getHoldByToken(dataId, input.hold_token);
  if (!hold || hold.event_id !== event.id) throw new TicketingError("hold_not_found", "Your reservation was not found. Please choose tickets again.", 404);
  if (hold.status === "ordered" || hold.status === "converted") throw new TicketingError("already_ordered", "These tickets have already been checked out", 409);
  if (hold.status !== "active" || new Date(hold.expires_at).getTime() <= Date.now()) throw new TicketingError("hold_expired", "Your reservation expired. Please choose tickets again.", 410);
  if (event.status !== "published") throw new TicketingError("not_on_sale", "Tickets are not on sale", 409);

  // Attendees per seat (blank seats default to the buyer) + required questions.
  const buyer = { name: input.name, email: input.email };
  const perLine = hold.lines.map((l) => ({ line: l, people: seatHolders(l.qty, input.attendees?.[l.ticket_type_id], buyer) }));
  for (const { line, people } of perLine) {
    people.forEach((p, i) => {
      const miss = missingAnswers(event.questions, p.answers);
      if (miss.length > 0) throw new TicketingError("answers_required", `${line.name} #${i + 1}: please answer ${miss.join(", ")}`, 400, { ticket_type_id: line.ticket_type_id, seat: i + 1, missing: miss });
    });
  }

  const goods: LineItem[] = hold.lines.map((l) => ({ description: `${event.title} — ${l.name}`.slice(0, 500), qty: l.qty, unit_minor: l.unit_minor, tax_rate_bp: 0, ...(l.tax_rate_id ? { tax_rate_id: l.tax_rate_id } : {}) }));

  // Promo codes (engagement vouchers): validated now, committed once the order exists.
  let discount: Awaited<ReturnType<typeof import("@/lib/engagement/discounts").applyDiscounts>> | null = null;
  if ((input.voucher_codes?.length ?? 0) > 0) {
    const { applyDiscounts } = await import("@/lib/engagement/discounts");
    const known = (await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, input.email]))?.id ?? null;
    discount = await applyDiscounts(dataId, { currency: event.currency, items: goods, contactId: known, voucherCodes: input.voucher_codes });
    if (discount.problems.length > 0) throw new TicketingError("discount_invalid", discount.problems[0].message, 400, { problems: discount.problems });
  }
  const lines: LineItem[] = discount ? [...goods, ...discount.lines] : goods;
  const totals = await resolveDocumentTotals(dataId, lines);
  if (discount && totals.total_minor < 0) throw new TicketingError("discount_invalid", "Discounts cannot reduce an order below zero");

  if (totals.total_minor > 0 && !(await canTakePayments(dataId, event.currency))) throw new TicketingError("payments_unavailable", "Online payment is not available right now. Please contact the organiser.", 503);

  const free = totals.total_minor === 0;
  // A free order emails whatever address was typed, at once: refused before anything is made when that inbox had enough.
  if (free && !(await freeOrderMailAllowed(dataId, input.email))) throw new TicketingError("rate_limited", "Too many ticket orders for this email address. Please try again in an hour.", 429);

  const contact = await matchOrCreateContact(dataId, { name: input.name, email: input.email, phone: input.phone ?? null });
  const consent = input.consent?.marketing === true;
  const order = await insertOrder(dataId, {
    customer_name: input.name,
    customer_email: input.email,
    customer_phone: input.phone ?? null,
    shipping_address: null,
    items: lines,
    subtotal_minor: totals.subtotal_minor,
    tax_minor: totals.tax_minor,
    shipping_minor: 0,
    total_minor: totals.total_minor,
    currency: event.currency,
    tax_breakdown: totals.breakdown,
    contact_id: contact?.id ?? null,
    cart_id: null,
    consent_marketing: consent,
    notes: `Event: ${event.title}`,
  });
  await query(`UPDATE orders SET channel = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [order.id, dataId, EVENTS_CHANNEL]);

  // Claim the hold before anything else: a second checkout with the same token sees the claim and stops.
  let claimed: boolean;
  try {
    claimed = free ? await claimFreeHold(dataId, event.id, hold.id, order.id, input.email, PAYMENT_HOLD_MINUTES) : await claimHoldForOrder(dataId, hold.id, order.id, input.email, PAYMENT_HOLD_MINUTES);
  } catch (err) {
    await deleteUnfinishedOrder(dataId, order.id).catch(() => undefined);
    throw err;
  }
  if (!claimed) {
    await deleteUnfinishedOrder(dataId, order.id).catch(() => undefined);
    throw new TicketingError("hold_expired", "Your reservation expired or was already used. Please choose tickets again.", 410);
  }

  const rollback = async () => {
    await query(`DELETE FROM ticket_order_lines WHERE user_id = $1 AND order_id = $2`, [dataId, order.id]).catch(() => undefined);
    await unclaimHold(dataId, hold.id, order.id).catch(() => undefined);
    await deleteUnfinishedOrder(dataId, order.id).catch(() => undefined);
  };

  try {
    for (const { line, people } of perLine) {
      await query(
        `INSERT INTO ticket_order_lines (id, user_id, order_id, event_id, hold_id, ticket_type_id, name, qty, unit_minor, currency, attendees) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [randomUUID(), dataId, order.id, event.id, hold.id, line.ticket_type_id, line.name, line.qty, line.unit_minor, event.currency, JSON.stringify(people)]
      );
    }
  } catch (err) {
    await rollback();
    throw err;
  }

  let invoiceId: string | null = null;
  if (totals.total_minor > 0) {
    let createdInvoice: string | null = null;
    try {
      const inv = await createInvoice(dataId, { contact_id: contact?.id ?? null, currency: event.currency, items: lines, due_at: new Date().toISOString(), terms_days: 0, notes: `Tickets: ${event.title} (order ${order.number})` });
      createdInvoice = inv.id;
      await query(`UPDATE invoices SET status = 'sent', sent_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [inv.id, dataId]);
      invoiceId = inv.id;
      if (inv.total_minor !== totals.total_minor) await query(`UPDATE orders SET total_minor = $3, tax_minor = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending_payment'`, [order.id, dataId, inv.total_minor, inv.tax_minor]);
      await linkOrderInvoice(dataId, order.id, inv.id);
    } catch (err) {
      // No order points at it any more: an issued invoice left behind would sit in receivables for ever.
      if (createdInvoice) await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('draft', 'sent')`, [createdInvoice, dataId]).catch(() => undefined);
      await rollback();
      throw err;
    }
  }

  if (discount) {
    try {
      const eng = await import("@/lib/engagement/discounts");
      await eng.commitDiscounts(dataId, discount, { kind: "order", id: order.id }, contact?.id ?? null);
    } catch (err) {
      await releaseHold(dataId, hold.id, "released").catch(() => undefined);
      if (invoiceId) await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'sent'`, [invoiceId, dataId]).catch(() => undefined);
      await query(`UPDATE orders SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending_payment'`, [order.id, dataId]).catch(() => undefined);
      throw new TicketingError("discount_invalid", err instanceof Error ? err.message : "A promo code could not be applied");
    }
  }

  if (contact?.created && input.consent?.marketing !== undefined) {
    void recordConsent(dataId, { kind: "contact", id: contact.id }, "marketing_email", consent ? "granted" : "withdrawn", "form", { ...evidence, text: `Event checkout: ${event.title}` }).catch(() => undefined);
  }
  if (contact?.id) void tagContact(dataId, contact.id, attendeeTag(event.slug));

  void emitEvent(dataId, { type: "order.created", entity: "order", entityId: order.id, data: { number: order.number, channel: EVENTS_CHANNEL, event_id: event.id, total_minor: totals.total_minor, currency: event.currency, customer_email: input.email, contact_id: contact?.id ?? null, invoice_id: invoiceId } });

  const link = await issueOrderTicketsLink(dataId, event, order.id, input.email);
  if (!invoiceId) {
    // Free order: paid on the spot, tickets issued now.
    await markEventOrderPaid(dataId, order.id, "free");
    return { order: (await getOrder(dataId, order.id)) ?? order, pay_url: null, tickets_url: link.url, tickets_token: link.token };
  }
  const pay = await createPayLink(dataId, invoiceId);
  return { order: (await getOrder(dataId, order.id)) ?? order, pay_url: pay.url, tickets_url: link.url, tickets_token: link.token };
}

/** pending_payment → paid for an events order, then convert the hold and issue tickets (idempotent). */
export async function markEventOrderPaid(dataId: string, orderId: string, paymentRef: string | null): Promise<boolean> {
  const moved = await withRetry(() =>
    query<{ id: string }>(`UPDATE orders SET status = 'paid', paid_at = NOW(), payment_ref = COALESCE(payment_ref, $3), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending_payment' AND channel = $4 RETURNING id`, [orderId, dataId, paymentRef, EVENTS_CHANNEL])
  );
  const hold = await getHoldForOrder(dataId, orderId);
  if (hold) await convertHold(dataId, hold.id);
  if (moved.length > 0) {
    const o = await getOrder(dataId, orderId);
    if (o) void emitEvent(dataId, { type: "order.paid", entity: "order", entityId: orderId, data: { number: o.number, channel: EVENTS_CHANNEL, total_minor: o.total_minor, currency: o.currency, customer_email: o.customer_email, contact_id: o.contact_id, invoice_id: o.invoice_id } });
  }
  await issueTicketsForOrder(dataId, orderId);
  return moved.length > 0;
}

/**
 * Invoked (dynamic import, inside try/catch) from recomputeInvoiceStatus when
 * an invoice flips to paid — before the storefront hook, so an events order is
 * already `paid` when markOrderPaidForInvoice looks at it (no shop email).
 */
export async function onPaidForTicketing(dataId: string, invoiceId: string): Promise<void> {
  if (!(await import("@/lib/table-exists").then((m) => m.tableExists("ticket_order_lines")))) return;
  const order = await queryOne<{ id: string; status: string; channel: string | null }>(`SELECT id, status, channel FROM orders WHERE user_id = $1 AND invoice_id = $2 ORDER BY created_at DESC LIMIT 1`, [dataId, invoiceId]).catch(() => null);
  if (!order || order.channel !== EVENTS_CHANNEL) return;
  if (order.status === "cancelled") {
    await settleLatePayment(dataId, order.id, invoiceId);
    return;
  }
  if (order.status !== "pending_payment" && order.status !== "paid") return;
  const pay = await queryOne<{ provider_ref: string | null }>(`SELECT provider_ref FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' ORDER BY created_at DESC LIMIT 1`, [invoiceId]).catch(() => null);
  await markEventOrderPaid(dataId, order.id, pay?.provider_ref ?? null);
}

/**
 * The buyer paid a checkout link after the reservation lapsed (the order was cancelled and its
 * invoice voided). Re-open the invoice so the payment can be recorded; `settleLatePayment` then
 * either fulfils the order or sends the money back. False for anything that is not an events order.
 */
export async function reopenLapsedInvoice(dataId: string, invoiceId: string): Promise<boolean> {
  const order = await queryOne<{ id: string }>(`SELECT id FROM orders WHERE user_id = $1 AND invoice_id = $2 AND channel = $3 AND status = 'cancelled' LIMIT 1`, [dataId, invoiceId, EVENTS_CHANNEL]).catch(() => null);
  if (!order) return false;
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE invoices SET status = 'sent', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'void' RETURNING id`, [invoiceId, dataId]));
  return rows.length > 0;
}

/** Late money on a cancelled order: issue the tickets when the seats are still free, otherwise refund in full and tell the buyer. */
async function settleLatePayment(dataId: string, orderId: string, invoiceId: string): Promise<void> {
  const hold = await getHoldForOrder(dataId, orderId);
  const event = hold ? await queryOne<{ status: string; ends_at: string | Date; title: string }>(`SELECT status, ends_at, title FROM ticketed_events WHERE id = $1 AND user_id = $2`, [hold.event_id, dataId]) : null;
  let seats = false;
  if (hold && event?.status === "published" && new Date(event.ends_at).getTime() > Date.now()) {
    seats = hold.status === "ordered" ? (await convertHold(dataId, hold.id)) !== "noop" : await retakeLapsedHold(dataId, hold.id);
  }
  if (seats) {
    await withRetry(() => query(`UPDATE orders SET status = 'pending_payment', cancelled_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'cancelled' AND channel = $3`, [orderId, dataId, EVENTS_CHANNEL]));
    const pay = await queryOne<{ provider_ref: string | null }>(`SELECT provider_ref FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' ORDER BY created_at DESC LIMIT 1`, [invoiceId]).catch(() => null);
    await markEventOrderPaid(dataId, orderId, pay?.provider_ref ?? null);
    return;
  }
  const order = await getOrder(dataId, orderId);
  const { listPayments, voidInvoice } = await import("@/lib/money/invoices");
  const { refundPayment } = await import("@/lib/money/credit-notes");
  let refunded = true;
  for (const p of await listPayments(invoiceId)) {
    const left = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
    if (p.status !== "succeeded" || left <= 0) continue;
    try {
      // Nothing was sold, so there is nothing to credit: the invoice is voided below.
      await refundPayment(dataId, invoiceId, { paymentId: p.id, amount_minor: left, reason: "Tickets were no longer available", also_credit: false });
    } catch (err) {
      refunded = false;
      console.error(`[ticketing] late payment ${p.id} on ${orderId} could not be refunded:`, err);
    }
  }
  if (refunded) await voidInvoice(dataId, invoiceId).catch((err) => console.error(`[ticketing] void after late payment failed for ${orderId}:`, err));
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [
    dataId,
    `Late ticket payment: ${order?.number ?? orderId}`,
    refunded ? `A payment for ${event?.title ?? "an event"} arrived after the reservation lapsed and the seats were gone. It was refunded.` : `A payment for ${event?.title ?? "an event"} arrived after the reservation lapsed and could not be refunded automatically. Refund it by hand.`,
  ]).catch(() => undefined);
  if (refunded && order?.customer_email) {
    const { enqueueNotification } = await import("@/lib/notifications/outbox");
    const i18n = await getRecipientI18n(dataId, { email: order.customer_email });
    const mail = ticketMail(i18n, "ticketLateRefund", { name: order.customer_name, event: event?.title ?? emailText("email.ticketLateRefund.eventFallback", i18n.locale), number: order.number });
    await enqueueNotification(dataId, {
      channel: "email",
      recipient: order.customer_email,
      subject: mail.subject,
      body: mail.body,
      data: { kind: "event_late_payment", category: "orders", order_id: orderId },
    }).catch(() => undefined);
  }
}

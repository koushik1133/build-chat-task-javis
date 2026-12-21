import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { createInvoice, createPayLink, listPayments, voidInvoice } from "@/lib/money/invoices";
import { tableExists } from "@/lib/table-exists";
import { resolveCurrency } from "@/lib/money/workspace-currency";

/**
 * Reservation deposits. A deposit is sold like a gift card: an invoice with one
 * gift card line, so the books carry it as money owed to the guest. When it is
 * paid a card is issued (its code is never shown) and the tab spends it as a
 * store credit tender, so revenue and tax post once, with the sale. A no show
 * expires the card, which the books release as other income; a refund goes back
 * through the provider that took it. What a bill does not use up goes back the
 * same way when the tab closes (deposit-returns.ts).
 */

const DEPOSIT_SKU = "TABLE-DEPOSIT";

async function depositProduct(dataId: string, currency: string): Promise<string> {
  const found = await queryOne<{ id: string }>(`SELECT id FROM products WHERE user_id = $1 AND sku = $2 AND currency = $3 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, `${DEPOSIT_SKU}-${currency}`, currency]);
  if (found) return found.id;
  const { createProduct } = await import("@/lib/inventory/products");
  const p = await createProduct(dataId, { name: "Table deposit", sku: `${DEPOSIT_SKU}-${currency}`, kind: "service", unit: "each", unit_price_minor: 0, cost_minor: 0, currency, tax_rate_bp: 0, track_stock: false, stock_on_hand: 0, reorder_point: 0, active: false });
  await query(`UPDATE products SET is_gift_card = TRUE WHERE id = $1 AND user_id = $2`, [p.id, dataId]);
  return p.id;
}

/** Invoice for a deposit, ready to pay. The reservation row (status pending_deposit) is the claim and already exists. */
export async function openDeposit(dataId: string, reservationId: string, input: { amountMinor: number; currency: string; contactId: string | null; description: string }): Promise<{ invoiceId: string; payUrl: string }> {
  if (!(await tableExists("gift_cards"))) throw new Error("Deposits need the gift card tables");
  const product = await depositProduct(dataId, input.currency);
  const inv = await createInvoice(dataId, { contact_id: input.contactId, currency: input.currency, items: [{ description: input.description, qty: 1, unit_minor: input.amountMinor, tax_rate_bp: 0, product_id: product }], due_at: new Date().toISOString(), terms_days: 0, notes: "Table deposit" });
  try {
    await query(`UPDATE invoices SET status = 'sent', sent_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [inv.id, dataId]);
    await query(`UPDATE rest_reservations SET deposit_invoice_id = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [reservationId, dataId, inv.id]);
    const pay = await createPayLink(dataId, inv.id);
    return { invoiceId: inv.id, payUrl: pay.url };
  } catch (err) {
    await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('draft', 'sent')`, [inv.id, dataId]).catch(() => undefined);
    throw err;
  }
}

export async function depositPayUrl(dataId: string, invoiceId: string): Promise<string | null> {
  return createPayLink(dataId, invoiceId).then((p) => p.url).catch(() => null);
}

export interface DepositRow {
  id: string;
  user_id: string;
  status: string;
  deposit_status: string;
  deposit_minor: string | number;
  deposit_invoice_id: string | null;
  deposit_card_id: string | null;
  contact_id: string | null;
  currency: string | null;
}
const COLS = "id, user_id, status, deposit_status, deposit_minor, deposit_invoice_id, deposit_card_id, contact_id, currency";

export async function depositRow(dataId: string, reservationId: string): Promise<DepositRow | null> {
  return queryOne<DepositRow>(`SELECT ${COLS} FROM rest_reservations WHERE id = $1 AND user_id = $2`, [reservationId, dataId]);
}

/**
 * Invoked (dynamic import, inside try/catch) from recomputeInvoiceStatus before
 * the engagement hook. It issues the card with the same reference the
 * engagement hook would use, so that hook finds it and never emails a code.
 */
export async function onPaidForRestaurant(dataId: string, invoiceId: string): Promise<void> {
  if (!(await tableExists("rest_reservations"))) return;
  const r = await queryOne<DepositRow>(`SELECT ${COLS} FROM rest_reservations WHERE user_id = $1 AND deposit_invoice_id = $2`, [dataId, invoiceId]);
  if (!r) return;
  const { issueGiftCard } = await import("@/lib/engagement/giftcards");
  const { card } = await issueGiftCard(dataId, { amountMinor: Number(r.deposit_minor), currency: await resolveCurrency(dataId, r.currency), purchaserContactId: r.contact_id, recipientEmail: null, message: "Table deposit", issuedVia: "storefront", refId: `inv:${invoiceId}:0:0`, sendEmail: false });
  // A first attempt that died between the two steps leaves the card issued; this claim is still the only one that books the table.
  const moved = await withRetry(() =>
    query<{ id: string }>(`UPDATE rest_reservations SET status = CASE WHEN status = 'pending_deposit' THEN 'booked' ELSE status END, deposit_status = 'paid', deposit_card_id = $3, hold_expires_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deposit_status = 'due' RETURNING id`, [r.id, dataId, card.id])
  );
  if (moved.length === 0) return;
  const { afterDepositPaid } = await import("./reservations");
  await afterDepositPaid(dataId, r.id);
}

/** The guest paid after the hold lapsed and the invoice was voided: reopen it so the money is recorded (then rebooked or refunded). */
export async function reopenLapsedDeposit(dataId: string, invoiceId: string): Promise<boolean> {
  if (!(await tableExists("rest_reservations"))) return false;
  const r = await queryOne<{ id: string }>(`SELECT id FROM rest_reservations WHERE user_id = $1 AND deposit_invoice_id = $2 AND status IN ('expired', 'cancelled')`, [dataId, invoiceId]).catch(() => null);
  if (!r) return false;
  const rows = await withRetry(() => query<{ id: string }>(`UPDATE invoices SET status = 'sent', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'void' RETURNING id`, [invoiceId, dataId]));
  return rows.length > 0;
}

export async function notifyOwner(dataId: string, title: string, body: string): Promise<void> {
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, title, body]).catch(() => undefined);
}

/** Give a paid deposit back. Claimed on the reservation and the card before the provider is called; true when the money went back. */
export async function refundDeposit(dataId: string, reservationId: string, reason: string): Promise<boolean> {
  const claimed = await withRetry(() => query<DepositRow>(`UPDATE rest_reservations SET deposit_status = 'refunding', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deposit_status = 'paid' RETURNING ${COLS}`, [reservationId, dataId]));
  const r = claimed[0];
  if (!r?.deposit_invoice_id) return false;
  const back = (): Promise<unknown> => query(`UPDATE rest_reservations SET deposit_status = 'paid', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deposit_status = 'refunding'`, [reservationId, dataId]);
  // Take the whole balance off the card first (a redeem row moves nothing in the books: voiding the invoice below releases the liability).
  const { redeemGiftCard, refundToGiftCard } = await import("@/lib/engagement/giftcards");
  const attempt = `${reservationId}:${randomUUID()}`;
  const amount = Number(r.deposit_minor);
  const putBack = async (minor: number): Promise<void> => {
    if (r.deposit_card_id && minor > 0) await refundToGiftCard(dataId, r.deposit_card_id, minor, { refKind: "deposit_refund_undo", refId: attempt }).catch((err) => console.error(`[restaurant] deposit card for ${reservationId} could not be restored:`, err));
  };
  let taken = 0;
  if (r.deposit_card_id) {
    taken = await redeemGiftCard(dataId, r.deposit_card_id, amount, { refKind: "deposit_refund", refId: attempt }).then((x) => x.applied).catch(() => 0);
    // Part of it was spent already: only an untouched deposit goes back.
    if (taken !== amount) {
      await putBack(taken);
      await back();
      return false;
    }
  }
  const { refundPayment } = await import("@/lib/money/credit-notes");
  const net = async (): Promise<number> => (await listPayments(r.deposit_invoice_id as string)).filter((p) => p.status === "succeeded").reduce((s, p) => s + Number(p.amount_minor) - Number(p.refunded_minor ?? 0), 0);
  const before = await net();
  try {
    for (const p of await listPayments(r.deposit_invoice_id)) {
      const left = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
      if (p.status === "succeeded" && left > 0) await refundPayment(dataId, r.deposit_invoice_id, { paymentId: p.id, amount_minor: left, reason });
    }
  } catch (err) {
    console.error(`[restaurant] deposit refund for ${reservationId} failed:`, err);
    // What did go back (one of several payments, or a refund that was sent and could not be noted) stays off the card.
    const sent = before - (await net().catch(() => 0));
    if (sent < amount) {
      await putBack(Math.min(taken, amount - sent));
      await back();
      await notifyOwner(dataId, "A table deposit could not be refunded", sent > 0 ? "Part of the deposit went back and the payment provider refused the rest. Refund it by hand from the invoice." : "The payment provider refused the refund. Refund it by hand from the invoice.");
      return false;
    }
  }
  await voidInvoice(dataId, r.deposit_invoice_id).catch((err) => console.error(`[restaurant] void after deposit refund failed for ${reservationId}:`, err));
  await query(`UPDATE rest_reservations SET deposit_status = 'refunded', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deposit_status = 'refunding'`, [reservationId, dataId]);
  return true;
}

/** A no show or a late cancellation keeps the deposit: the card expires, and the books release it as other income. */
export async function forfeitDeposit(dataId: string, reservationId: string): Promise<boolean> {
  const rows = await withRetry(() => query<DepositRow>(`UPDATE rest_reservations SET deposit_status = 'forfeited', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deposit_status = 'paid' RETURNING ${COLS}`, [reservationId, dataId]));
  const card = rows[0]?.deposit_card_id;
  if (!card) return false;
  await query(`UPDATE gift_cards SET status = 'expired', expires_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'active'`, [card, dataId]);
  return true;
}

/** The unpaid invoice of a reservation that will not happen. */
export async function dropUnpaidDeposit(dataId: string, reservationId: string): Promise<void> {
  const r = await depositRow(dataId, reservationId);
  if (r?.deposit_status === "due" && r.deposit_invoice_id) await voidInvoice(dataId, r.deposit_invoice_id).catch(() => undefined);
}

/** Balance a tab may spend, and the card that holds it. */
export async function usableDeposit(dataId: string, reservationId: string | null): Promise<{ cardId: string; balance_minor: number } | null> {
  if (!reservationId) return null;
  const r = await depositRow(dataId, reservationId);
  if (!r?.deposit_card_id || (r.deposit_status !== "paid" && r.deposit_status !== "applied")) return null;
  const card = await queryOne<{ balance_minor: string | number }>(`SELECT balance_minor FROM gift_cards WHERE id = $1 AND user_id = $2 AND status = 'active'`, [r.deposit_card_id, dataId]);
  if (!card || Number(card.balance_minor) <= 0) return null;
  // Refunded on the invoice itself: the guest has that money back, so the bill cannot have it too.
  const { refundedElsewhere } = await import("./deposit-returns");
  const gone = r.deposit_invoice_id ? await refundedElsewhere(dataId, r.deposit_invoice_id, Number(r.deposit_minor)) : 0;
  const left = Number(card.balance_minor) - gone;
  return left > 0 ? { cardId: r.deposit_card_id, balance_minor: left } : null;
}

export async function matchOrCreateContact(dataId: string, input: { name: string; email?: string | null; phone?: string | null }): Promise<string | null> {
  const email = input.email?.trim().toLowerCase() || null;
  if (!email) return null;
  try {
    const hit = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, email]);
    if (hit) return hit.id;
    const id = randomUUID();
    await query(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact) VALUES ($1, $2, 'general', $3, $4, $5, '["restaurant"]', 'customer', NULL, NOW())`, [id, dataId, input.name.slice(0, 200), email, input.phone?.trim() || null]);
    const { emitEvent } = await import("@/lib/events/bus");
    void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "restaurant" } });
    return id;
  } catch (err) {
    console.error("[restaurant] contact match failed:", err);
    return null;
  }
}

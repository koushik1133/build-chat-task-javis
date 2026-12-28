import { query, queryOne, withRetry } from "@/lib/dsql";
import { chargedWorking } from "@/lib/money/charged";
import { createCreditNote, refundPayment } from "@/lib/money/credit-notes";
import { createInvoice, getInvoice, listPayments, sendInvoice, type InvoiceDTO } from "@/lib/money/invoices";
import type { LineItem } from "@/lib/money/items";
import { getBillingSettings } from "@/lib/money/settings";
import { isOnlineProvider } from "@/lib/payments/resolve";

/**
 * Money the module asks for always goes out as an invoice, so payments, part payments, reminders,
 * the portal, PDFs and the ledger all work without a second money path. `marker` is stored on the
 * invoice (`schedule_id`), which makes a half-finished run recoverable: the retry finds the invoice
 * it already made instead of making another.
 */
export async function issueInvoice(dataId: string, o: { marker: string; contactId: string | null; currency: string; items: LineItem[]; dueDate: string; notes?: string | null; send: boolean }): Promise<InvoiceDTO> {
  const prior = await queryOne<{ id: string }>(`SELECT id FROM invoices WHERE user_id = $1 AND schedule_id = $2 AND status <> 'void' ORDER BY created_at ASC LIMIT 1`, [dataId, o.marker]);
  let inv = prior ? await getInvoice(dataId, prior.id) : null;
  if (!inv) inv = await createInvoice(dataId, { contact_id: o.contactId, currency: o.currency, items: o.items, due_at: `${o.dueDate}T23:59:59.000Z`, notes: o.notes ?? null, schedule_id: o.marker });
  if (inv.status === "draft") {
    if (o.send && inv.contact_email) {
      try {
        await sendInvoice(dataId, inv.id);
      } catch (err) {
        console.error(`[property] invoice ${inv.id} email failed:`, err instanceof Error ? err.message : err);
      }
    }
    // Issued whether or not the email went out: the customer owes it and sees it in the portal.
    await withRetry(() => query(`UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [inv?.id, dataId]));
  }
  return (await getInvoice(dataId, inv.id)) ?? inv;
}

/** Close an invoice nobody has paid anything on: void, or credited for the rest when part of it was credited before. False when money already moved. */
export async function voidUnpaid(dataId: string, invoiceId: string): Promise<boolean> {
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) return false;
  if (inv.credited_minor > 0) {
    if (inv.paid_minor > 0 || inv.status === "void") return false;
    await creditDown(dataId, invoiceId, 0, inv.items[0]?.tax_rate_bp ?? 0, `Invoice ${inv.number} cancelled`);
    return true;
  }
  const rows = await withRetry(() => query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('draft', 'sent', 'overdue') AND paid_minor = 0 RETURNING id`, [invoiceId, dataId]));
  return rows.length > 0;
}

/** Credit an invoice so that `keep` is what it is worth. What was credited before counts; nothing happens when it is already there. */
export async function creditDown(dataId: string, invoiceId: string, keep: number, taxBp: number, label: string): Promise<void> {
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv || inv.status === "void" || inv.status === "draft") return;
  const gross = inv.total_minor - keep - inv.credited_minor;
  if (gross > 0) await creditGross(dataId, invoiceId, gross, taxBp, label);
}

/** The sale never was and all its money went back: void it, or credit the rest when it carries a credit note. */
export async function undoSale(dataId: string, invoiceId: string, taxBp: number, label: string): Promise<void> {
  const inv = await getInvoice(dataId, invoiceId);
  if (inv && inv.credited_minor > 0) await creditDown(dataId, invoiceId, 0, taxBp, label);
  else await query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND paid_minor = 0`, [invoiceId, dataId]);
}

/**
 * Give back up to `amount` of what was paid; returns what went back. Cash, bank and other payments taken outside a
 * provider are marked as refunded and a person is told to hand the money over.
 */
export async function refundInvoice(dataId: string, invoiceId: string, amount: number, reason: string): Promise<number> {
  let left = amount;
  let byHand = false;
  for (const p of await listPayments(invoiceId)) {
    if (left <= 0) break;
    const free = Number(p.amount_minor) - Number(p.refunded_minor ?? 0);
    if (p.status !== "succeeded" || free <= 0 || p.provider === "security_deposit") continue;
    const part = Math.min(free, left);
    try {
      await refundPayment(dataId, invoiceId, { paymentId: p.id, amount_minor: part, reason });
      left -= part;
      if (!isOnlineProvider(p.provider) && p.provider !== "gift_card" && p.provider !== "deposit") byHand = true;
    } catch (err) {
      console.error(`[property] refund of payment ${p.id} failed:`, err instanceof Error ? err.message : err);
    }
  }
  if (byHand) await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, "Hand back a payment", `${reason}: part of it was paid outside online payments. It is marked as refunded; give the money back by hand.`]).catch(() => undefined);
  return amount - left;
}

/** Credit exactly `gross` of an invoice, split into net and tax, so the books show what was really earned. */
export async function creditGross(dataId: string, invoiceId: string, gross: number, taxBp: number, label: string): Promise<void> {
  // As the invoice's own prices were, even if "prices include tax" was switched since it was made.
  const inv = await getInvoice(dataId, invoiceId);
  const working = inv ? await chargedWorking(dataId, inv) : null;
  const inclusive = working ? working.inclusive : (await getBillingSettings(dataId)).prices_include_tax;
  const items: LineItem[] = [];
  if (taxBp <= 0 || inclusive) items.push({ description: label, qty: 1, unit_minor: gross, tax_rate_bp: Math.max(0, taxBp) });
  else {
    const net = Math.round((gross * 10_000) / (10_000 + taxBp));
    const rest = gross - net - Math.floor((net * taxBp) / 10_000 + 0.5);
    items.push({ description: label, qty: 1, unit_minor: net, tax_rate_bp: taxBp });
    if (rest !== 0) items.push({ description: "Rounding", qty: 1, unit_minor: rest, tax_rate_bp: 0 });
  }
  await createCreditNote(dataId, { invoice_id: invoiceId, items, reason: label, issue: true });
}

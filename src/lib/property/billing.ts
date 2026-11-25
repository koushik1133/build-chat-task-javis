import { query, queryOne, withRetry } from "@/lib/dsql";
import { createInvoice, getInvoice, sendInvoice, type InvoiceDTO } from "@/lib/money/invoices";
import type { LineItem } from "@/lib/money/items";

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

/** Void an invoice nobody has paid anything on. False when money already moved. */
export async function voidUnpaid(dataId: string, invoiceId: string): Promise<boolean> {
  const rows = await withRetry(() => query(`UPDATE invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('draft', 'sent', 'overdue') AND paid_minor = 0 RETURNING id`, [invoiceId, dataId]));
  return rows.length > 0;
}

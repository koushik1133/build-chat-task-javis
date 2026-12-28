import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { adjustStock, resolveLocation } from "@/lib/inventory/stock";
import { getProductsByIds } from "@/lib/inventory/products";
import { resolveDocumentTotals } from "@/lib/money/tax-rates";
import type { LineItem } from "@/lib/money/items";
import { getPurchaseOrder, listReceipts, parsePoLines, type PoLine, type PurchaseOrderDTO } from "./purchase-orders";
import { postDebitNote } from "./debit-note-ledger";
import { debitNoteProgress, planDebitNoteLines } from "./debit-notes-pure";
import { orderedByProduct, receivedByProduct } from "./pure";

/**
 * Supplier returns and debit notes.
 *
 * A delivery arrives damaged, wrong or repriced: the owner returns goods
 * from a received purchase order, quantity per line. One call
 *   - checks each line against what was received less what was already sent back,
 *   - takes the units off the shelf (tracked products only; a stock movement
 *     `adjust` with the debit note as reference),
 *   - writes the debit note (what the supplier credits us, tax included),
 *   - lowers what is owed: the credit goes onto the order's supplier bill
 *     (`credited_minor`), and whatever the bill cannot absorb (already paid)
 *     stays as credit held with the supplier,
 *   - posts the ledger entry (see debit-note-ledger.ts).
 *
 * Two people returning the same units at once cannot both succeed: the note is
 * written with one statement that also claims the purchase order row (its
 * `updated_at` must still be the value the caps were computed from), the same
 * pattern receiving uses.
 */

export const DebitNoteLineSchema = z
  .object({
    product_id: z.string().min(1).max(100),
    qty: z.number().int().min(1).max(1_000_000),
    /** Credit per unit if the supplier agreed another price; omitted = the price on the purchase order. */
    unit_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
  })
  .strict();

export const DebitNoteInputSchema = z
  .object({
    lines: z.array(DebitNoteLineSchema).min(1).max(200),
    reason: z.string().trim().max(1000).nullable().optional(),
    /** Location the goods leave from (default location when omitted). */
    location_id: z.string().min(1).max(100).nullable().optional(),
    /** A unique value per attempt: sending the same key again returns the note already made. */
    request_key: z.string().trim().min(8).max(100).optional(),
  })
  .strict();
export type DebitNoteInput = z.infer<typeof DebitNoteInputSchema>;

interface DebitNoteRow {
  id: string;
  user_id: string;
  supplier_id: string;
  purchase_order_id: string;
  bill_id: string | null;
  number: string;
  status: string;
  reason: string | null;
  items: string | null;
  subtotal_minor: string | number;
  tax_minor: string | number;
  total_minor: string | number;
  applied_minor: string | number;
  currency: string;
  location_id: string | null;
  created_by: string | null;
  created_at: string | Date;
}

export interface DebitNoteDTO {
  id: string;
  supplier_id: string;
  purchase_order_id: string;
  po_number: string | null;
  bill_id: string | null;
  number: string;
  status: string;
  reason: string | null;
  items: PoLine[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  /** Taken off a bill. */
  applied_minor: number;
  /** Credit still held with the supplier (not yet taken off a bill). */
  unapplied_minor: number;
  currency: string;
  created_by: string | null;
  created_at: string;
}

const COLS = "id, user_id, supplier_id, purchase_order_id, bill_id, number, status, reason, items, subtotal_minor, tax_minor, total_minor, applied_minor, currency, location_id, created_by, created_at";

function toDTO(r: DebitNoteRow, poNumber: string | null = null): DebitNoteDTO {
  const total = Number(r.total_minor);
  const applied = Number(r.applied_minor ?? 0);
  return {
    id: r.id,
    supplier_id: r.supplier_id,
    purchase_order_id: r.purchase_order_id,
    po_number: poNumber,
    bill_id: r.bill_id,
    number: r.number,
    status: r.status,
    reason: r.reason,
    items: parsePoLines(r.items),
    subtotal_minor: Number(r.subtotal_minor),
    tax_minor: Number(r.tax_minor),
    total_minor: total,
    applied_minor: applied,
    unapplied_minor: Math.max(total - applied, 0),
    currency: r.currency,
    created_by: r.created_by,
    created_at: new Date(r.created_at).toISOString(),
  };
}

export async function listDebitNotes(dataId: string, opts: { purchaseOrderId?: string | null; supplierId?: string | null; limit?: number } = {}): Promise<DebitNoteDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT d.${COLS.split(", ").join(", d.")}, po.number AS po_number FROM supplier_debit_notes d LEFT JOIN purchase_orders po ON po.id = d.purchase_order_id AND po.user_id = d.user_id WHERE d.user_id = $1`;
  if (opts.purchaseOrderId) {
    params.push(opts.purchaseOrderId);
    sql += ` AND d.purchase_order_id = $${params.length}`;
  }
  if (opts.supplierId) {
    params.push(opts.supplierId);
    sql += ` AND d.supplier_id = $${params.length}`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY d.created_at DESC LIMIT $${params.length}`;
  const rows = await query<DebitNoteRow & { po_number: string | null }>(sql, params);
  return rows.map((r) => toDTO(r, r.po_number));
}

export async function getDebitNote(dataId: string, id: string): Promise<DebitNoteDTO | null> {
  const r = await queryOne<DebitNoteRow & { po_number: string | null }>(
    `SELECT d.${COLS.split(", ").join(", d.")}, po.number AS po_number FROM supplier_debit_notes d LEFT JOIN purchase_orders po ON po.id = d.purchase_order_id AND po.user_id = d.user_id WHERE d.id = $1 AND d.user_id = $2`,
    [id, dataId]
  );
  return r ? toDTO(r, r.po_number) : null;
}

/** Units that can still go back per product: received less already returned. */
export async function returnableForPurchaseOrder(dataId: string, po: PurchaseOrderDTO): Promise<Array<{ product_id: string; ordered: number; received: number; returned: number; returnable: number }>> {
  const [receipts, notes] = await Promise.all([listReceipts(dataId, po.id), listDebitNotes(dataId, { purchaseOrderId: po.id, limit: 500 })]);
  return debitNoteProgress(orderedByProduct(po.items), receivedByProduct(receipts.map((r) => r.lines)), notes.map((n) => n.items));
}

class DebitNoteRace extends Error {
  code = "40001";
  constructor() {
    super("purchase order changed while returning goods (OC000)");
  }
}

async function nextDebitNoteNumber(dataId: string): Promise<string> {
  return withRetry(async () => {
    const row = await queryOne<{ next_value: number | string }>(`SELECT next_value FROM doc_counters WHERE user_id = $1 AND kind = 'debit_note'`, [dataId]);
    let n: number;
    if (!row) {
      const ins = await query<{ user_id: string }>(`INSERT INTO doc_counters (user_id, kind, next_value) VALUES ($1, 'debit_note', 2) ON CONFLICT (user_id, kind) DO NOTHING RETURNING user_id`, [dataId]);
      if (ins.length === 0) throw new DebitNoteRace();
      n = 1;
    } else {
      n = Number(row.next_value);
      const upd = await query<{ user_id: string }>(`UPDATE doc_counters SET next_value = $2 WHERE user_id = $1 AND kind = 'debit_note' AND next_value = $3 RETURNING user_id`, [dataId, n + 1, n]);
      if (upd.length === 0) throw new DebitNoteRace();
    }
    return `DN-${String(n).padStart(6, "0")}`;
  }, 8);
}

export interface CreateDebitNoteResult {
  debit_note: DebitNoteDTO;
  /** Units taken off the shelf. */
  stock_removed: Array<{ product_id: string; qty: number }>;
}

/** Return goods from a received purchase order to its supplier and raise the debit note. */
export async function createDebitNote(dataId: string, purchaseOrderId: string, input: DebitNoteInput, actorId?: string | null): Promise<CreateDebitNoteResult> {
  return withRetry(() => createOnce(dataId, purchaseOrderId, input, actorId), 5);
}

async function createOnce(dataId: string, purchaseOrderId: string, input: DebitNoteInput, actorId?: string | null): Promise<CreateDebitNoteResult> {
  if (input.request_key) {
    const again = await queryOne<{ id: string }>(`SELECT id FROM supplier_debit_notes WHERE user_id = $1 AND request_key = $2`, [dataId, input.request_key]);
    if (again) {
      const dn = await getDebitNote(dataId, again.id);
      if (dn && dn.purchase_order_id === purchaseOrderId) return { debit_note: dn, stock_removed: [] };
    }
  }
  const po = await getPurchaseOrder(dataId, purchaseOrderId);
  if (!po) throw new Error("Purchase order not found");
  if (po.status !== "partially_received" && po.status !== "received") throw new Error("Goods can only be returned from a purchase order that has been received");

  const progress = await returnableForPurchaseOrder(dataId, po);
  const planned = planDebitNoteLines(input.lines, po.items, progress);
  if (!planned.ok) throw new Error(planned.error);

  const products = await getProductsByIds(dataId, planned.lines.map((l) => l.product_id));
  const lineItems: LineItem[] = planned.lines.map((l) => ({ description: l.description, qty: l.qty, unit_minor: l.unit_minor, tax_rate_bp: l.tax_rate_bp ?? 0, tax_rate_id: l.tax_rate_id ?? null, tax_rate_ids: l.tax_rate_ids, product_id: l.product_id }));
  const totals = await resolveDocumentTotals(dataId, lineItems);
  const stocked = planned.lines.filter((l) => products.get(l.product_id)?.track_stock);
  for (const l of stocked) {
    const p = products.get(l.product_id);
    if (p && p.stock_available < l.qty) throw new Error(`Only ${p.stock_available} of "${p.name}" are free to send back (the rest is reserved or sold)`);
  }

  // An explicit location must belong to this workspace and be open (the default location otherwise).
  if (stocked.length > 0) await resolveLocation(dataId, input.location_id ?? null);
  const id = randomUUID();
  const number = await nextDebitNoteNumber(dataId);
  const claimed = await query<{ id: string }>(
    `WITH claim AS (
       UPDATE purchase_orders SET updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND date_trunc('milliseconds', updated_at) = $3::timestamptz AND status IN ('partially_received', 'received')
        RETURNING id, supplier_id
     )
     INSERT INTO supplier_debit_notes (id, user_id, supplier_id, purchase_order_id, number, status, reason, items, subtotal_minor, tax_minor, total_minor, applied_minor, currency, location_id, request_key, created_by)
     SELECT $4, $2, claim.supplier_id, claim.id, $5, 'issued', $6, $7, $8, $9, $10, 0, $11, $12, $13, $14 FROM claim RETURNING id`,
    [po.id, dataId, new Date(po.updated_at).toISOString(), id, number, input.reason ?? null, JSON.stringify(planned.lines), totals.subtotal_minor, totals.tax_minor, totals.total_minor, po.currency, input.location_id ?? null, input.request_key ?? null, actorId ?? null]
  ).catch(async (err: unknown) => {
    // The same request_key arrived twice at once: the other call made the note; hand it back.
    if (input.request_key && String((err as { code?: unknown })?.code ?? "") === "23505") {
      const again = await queryOne<{ id: string }>(`SELECT id FROM supplier_debit_notes WHERE user_id = $1 AND request_key = $2`, [dataId, input.request_key]);
      if (again) return [{ id: "__existing__:" + again.id }];
    }
    throw err;
  });
  if (claimed.length === 0) throw new DebitNoteRace();
  if (claimed[0].id.startsWith("__existing__:")) {
    const dn = await getDebitNote(dataId, claimed[0].id.slice("__existing__:".length));
    if (dn) return { debit_note: dn, stock_removed: [] };
    throw new DebitNoteRace();
  }

  // The goods leave. A failure part-way puts back what already went and withdraws the note, so nothing is half-returned.
  const removed: Array<{ product_id: string; qty: number }> = [];
  try {
    for (const l of stocked) {
      await adjustStock(dataId, l.product_id, { kind: "adjust", qty: -l.qty, ref_kind: "supplier_return", ref_id: id, note: `Returned to supplier on ${number}`, location_id: input.location_id ?? null }, actorId ?? null);
      removed.push({ product_id: l.product_id, qty: l.qty });
    }
  } catch (err) {
    for (const r of removed) {
      await adjustStock(dataId, r.product_id, { kind: "adjust", qty: r.qty, ref_kind: "supplier_return", ref_id: id, note: `Return of ${number} withdrawn`, location_id: input.location_id ?? null }, actorId ?? null).catch((e) => console.error(`[debit-notes] could not put back ${r.product_id}:`, e));
    }
    await query(`DELETE FROM supplier_debit_notes WHERE id = $1 AND user_id = $2`, [id, dataId]).catch(() => undefined);
    throw err;
  }

  const dn = await getDebitNote(dataId, id);
  if (!dn) throw new Error("Debit note vanished after insert");
  try {
    await postDebitNote(dataId, dn, planned.lines.map((l) => ({ product_id: l.product_id, qty: l.qty, unit_minor: l.unit_minor, stocked: Boolean(products.get(l.product_id)?.track_stock), tax_rate_bp: l.tax_rate_bp ?? 0, tax_rate_id: l.tax_rate_id ?? null, tax_rate_ids: l.tax_rate_ids })));
  } catch (err) {
    console.error(`[debit-notes] ledger posting for ${number} failed:`, err);
  }
  await applyDebitNotesToPoBill(dataId, po.id).catch((err) => console.error(`[debit-notes] applying ${number} to the bill failed:`, err));
  void emitEvent(dataId, { type: "supplier_debit_note.created", entity: "supplier_debit_note", entityId: id, data: { number, purchase_order_id: po.id, supplier_id: po.supplier_id, total_minor: totals.total_minor, currency: po.currency, lines: planned.lines.length } });
  return { debit_note: (await getDebitNote(dataId, id)) ?? dn, stock_removed: removed };
}

/**
 * Take every debit note of this purchase order that still holds credit off the order's open supplier bill,
 * up to what is left to pay on it. Safe to repeat; each step is a conditional UPDATE. Also called when the
 * bill is created after the goods went back.
 */
export async function applyDebitNotesToPoBill(dataId: string, purchaseOrderId: string): Promise<number> {
  const bill = await queryOne<{ id: string; currency: string }>(
    `SELECT id, currency FROM supplier_bills WHERE user_id = $1 AND purchase_order_id = $2 AND status IN ('open', 'partially_paid') ORDER BY created_at DESC LIMIT 1`,
    [dataId, purchaseOrderId]
  );
  if (!bill) return 0;
  const notes = await query<{ id: string; total_minor: string | number; applied_minor: string | number; currency: string }>(
    `SELECT id, total_minor, applied_minor, currency FROM supplier_debit_notes WHERE user_id = $1 AND purchase_order_id = $2 AND applied_minor < total_minor AND currency = $3 ORDER BY created_at ASC LIMIT 100`,
    [dataId, purchaseOrderId, bill.currency]
  );
  let applied = 0;
  for (const n of notes) {
    const got = await withRetry(async () => {
      const b = await queryOne<{ total_minor: string | number; paid_minor: string | number; credited_minor: string | number | null; status: string }>(`SELECT total_minor, paid_minor, credited_minor, status FROM supplier_bills WHERE id = $1 AND user_id = $2`, [bill.id, dataId]);
      if (!b || (b.status !== "open" && b.status !== "partially_paid")) return 0;
      const room = Number(b.total_minor) - Number(b.paid_minor) - Number(b.credited_minor ?? 0);
      const dnNow = await queryOne<{ total_minor: string | number; applied_minor: string | number }>(`SELECT total_minor, applied_minor FROM supplier_debit_notes WHERE id = $1 AND user_id = $2`, [n.id, dataId]);
      if (!dnNow) return 0;
      const take = Math.min(room, Number(dnNow.total_minor) - Number(dnNow.applied_minor));
      if (take <= 0) return 0;
      const credited = Number(b.credited_minor ?? 0);
      const settled = Number(b.paid_minor) + credited + take >= Number(b.total_minor);
      // The note first (a plain counter, easy to take back), then the bill, which is the guarded step.
      const mark = await query<{ id: string }>(`UPDATE supplier_debit_notes SET applied_minor = applied_minor + $3, bill_id = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND applied_minor = $5 RETURNING id`, [n.id, dataId, take, bill.id, Number(dnNow.applied_minor)]);
      if (mark.length === 0) throw new DebitNoteRace();
      const upd = await query<{ id: string }>(
        `UPDATE supplier_bills SET credited_minor = $3, status = $4, paid_at = CASE WHEN $4 = 'paid' THEN COALESCE(paid_at, NOW()) ELSE paid_at END, updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND status IN ('open', 'partially_paid') AND paid_minor = $5 AND COALESCE(credited_minor, 0) = $6 RETURNING id`,
        [bill.id, dataId, credited + take, settled ? "paid" : "partially_paid", Number(b.paid_minor), credited]
      );
      if (upd.length === 0) {
        await query(`UPDATE supplier_debit_notes SET applied_minor = applied_minor - $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND applied_minor = $4`, [n.id, dataId, take, Number(dnNow.applied_minor) + take]);
        throw new DebitNoteRace();
      }
      return take;
    }, 6);
    applied += got;
  }
  return applied;
}

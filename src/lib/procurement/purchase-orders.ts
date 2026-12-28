import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { CurrencySchema, formatMoney } from "@/lib/money/items";
import { businessName } from "@/lib/money/quotes";
import { resolveDocumentTotals } from "@/lib/money/tax-rates";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { getSupplier } from "./suppliers";
import { assertNotGroups } from "@/lib/inventory/variants";
import { PO_STATUSES, orderedByProduct, receivedByProduct, receiptProgress, type PoStatus, type ReceiptProgress } from "./pure";
import { partialOf } from "@/lib/validation/partial";
import { Timestamp } from "@/lib/validation/timestamp";

/**
 * Purchase orders: what we asked a supplier to deliver. Line items reuse the
 * billing line shape (`unit_minor` is the unit COST). Totals run through the
 * same tax engine as quotes and invoices (catalogue rates or inline bp).
 */

export const PoLineSchema = z.object({
  description: z.string().trim().min(1).max(500),
  qty: z.number().finite().min(0).max(1_000_000),
  /** Unit cost in minor units. */
  unit_minor: z.number().int().min(0).max(1_000_000_000_000),
  tax_rate_bp: z.number().int().min(0).max(10_000).default(0),
  tax_rate_id: z.string().max(100).nullable().optional(),
  tax_rate_ids: z.array(z.string().max(100)).max(5).optional(),
  product_id: z.string().max(100).optional(),
});
export type PoLine = z.infer<typeof PoLineSchema>;
export const PoLinesSchema = z.array(PoLineSchema).max(200);

export function parsePoLines(raw: string | null | undefined): PoLine[] {
  if (!raw) return [];
  try {
    const r = PoLinesSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}

export interface PurchaseOrderRow {
  id: string;
  user_id: string;
  supplier_id: string;
  number: string;
  status: PoStatus;
  items: string | null;
  subtotal_minor: string | number;
  tax_minor: string | number;
  total_minor: string | number;
  currency: string;
  expected_at: string | null;
  notes: string | null;
  sent_at: string | null;
  received_at: string | null;
  closed_short_at?: string | null;
  closed_short_note?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

type JoinedRow = PurchaseOrderRow & { supplier_name: string | null; supplier_email: string | null };

export interface PurchaseOrderDTO {
  id: string;
  supplier_id: string;
  supplier_name: string | null;
  supplier_email: string | null;
  number: string;
  status: PoStatus;
  items: PoLine[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  currency: string;
  expected_at: string | null;
  notes: string | null;
  sent_at: string | null;
  received_at: string | null;
  /** Set when the order was closed with part of it never delivered. */
  closed_short_at: string | null;
  closed_short_note: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const SELECT = `SELECT po.*, s.name AS supplier_name, s.email AS supplier_email FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id`;

function toDTO(r: JoinedRow): PurchaseOrderDTO {
  return {
    id: r.id,
    supplier_id: r.supplier_id,
    supplier_name: r.supplier_name,
    supplier_email: r.supplier_email,
    number: r.number,
    status: r.status,
    items: parsePoLines(r.items),
    subtotal_minor: Number(r.subtotal_minor),
    tax_minor: Number(r.tax_minor),
    total_minor: Number(r.total_minor),
    currency: r.currency,
    expected_at: r.expected_at,
    notes: r.notes,
    sent_at: r.sent_at,
    received_at: r.received_at,
    closed_short_at: r.closed_short_at ?? null,
    closed_short_note: r.closed_short_note ?? null,
    created_by: r.created_by,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export const PurchaseOrderInputSchema = z
  .object({
    supplier_id: z.string().min(1).max(100),
    currency: CurrencySchema.optional(),
    items: PoLinesSchema.default([]),
    expected_at: Timestamp.nullable().optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .strict();
export type PurchaseOrderInput = z.infer<typeof PurchaseOrderInputSchema>;

export const PurchaseOrderPatchSchema = partialOf(PurchaseOrderInputSchema).strict();
export type PurchaseOrderPatch = z.infer<typeof PurchaseOrderPatchSchema>;

export interface ListPurchaseOrdersOpts {
  status?: string | null;
  supplierId?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listPurchaseOrders(dataId: string, opts: ListPurchaseOrdersOpts = {}): Promise<PurchaseOrderDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${SELECT} WHERE po.user_id = $1`;
  if (opts.status && (PO_STATUSES as readonly string[]).includes(opts.status)) {
    params.push(opts.status);
    sql += ` AND po.status = $${params.length}`;
  }
  if (opts.supplierId) {
    params.push(opts.supplierId);
    sql += ` AND po.supplier_id = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "po." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY ${keysetOrder("po.")} LIMIT $${params.length}`;
  return (await query<JoinedRow>(sql, params)).map(toDTO);
}

export async function getPurchaseOrder(dataId: string, id: string): Promise<PurchaseOrderDTO | null> {
  const row = await queryOne<JoinedRow>(`${SELECT} WHERE po.id = $1 AND po.user_id = $2`, [id, dataId]);
  return row ? toDTO(row) : null;
}

export async function createPurchaseOrder(dataId: string, input: PurchaseOrderInput, actorId?: string | null): Promise<PurchaseOrderDTO> {
  const supplier = await getSupplier(dataId, input.supplier_id);
  if (!supplier) throw new Error("Supplier not found");
  await assertNotGroups(dataId, input.items.map((i) => i.product_id));
  const id = randomUUID();
  const [totals, number] = await Promise.all([resolveDocumentTotals(dataId, input.items), nextDocNumber(dataId, "purchase_order")]);
  await query(
    `INSERT INTO purchase_orders (id, user_id, supplier_id, number, status, items, subtotal_minor, tax_minor, total_minor, currency, expected_at, notes, created_by)
     VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id, dataId, supplier.id, number, JSON.stringify(input.items), totals.subtotal_minor, totals.tax_minor, totals.total_minor,
      (input.currency ?? supplier.currency).toUpperCase(), input.expected_at ?? null, input.notes ?? null, actorId ?? null,
    ]
  );
  const po = await getPurchaseOrder(dataId, id);
  if (!po) throw new Error("Purchase order vanished after insert");
  return po;
}

export async function updatePurchaseOrder(dataId: string, id: string, patch: PurchaseOrderPatch): Promise<PurchaseOrderDTO> {
  const po = await getPurchaseOrder(dataId, id);
  if (!po) throw new Error("Purchase order not found");
  if (po.status === "cancelled" || po.status === "received") throw new Error(`Purchase order is ${po.status} and cannot be edited`);
  if (patch.items && po.status !== "draft" && po.status !== "sent") throw new Error("Line items cannot change once receiving has started");
  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [id, dataId];
  const push = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.supplier_id !== undefined) {
    if (!(await getSupplier(dataId, patch.supplier_id))) throw new Error("Supplier not found");
    push("supplier_id", patch.supplier_id);
  }
  if (patch.currency !== undefined) push("currency", patch.currency.toUpperCase());
  if (patch.expected_at !== undefined) push("expected_at", patch.expected_at);
  if (patch.notes !== undefined) push("notes", patch.notes);
  if (patch.items) {
    await assertNotGroups(dataId, patch.items.map((i) => i.product_id));
    const t = await resolveDocumentTotals(dataId, patch.items);
    push("items", JSON.stringify(patch.items));
    push("subtotal_minor", t.subtotal_minor);
    push("tax_minor", t.tax_minor);
    push("total_minor", t.total_minor);
  }
  await query(`UPDATE purchase_orders SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2`, params);
  const out = await getPurchaseOrder(dataId, id);
  if (!out) throw new Error("Purchase order not found");
  return out;
}

/** One mailbox and nothing else: no list, no display name, no line breaks that could add a header. */
function isSingleAddress(v: string): boolean {
  return v.length <= 200 && !/[\s\x00-\x1f\x7f,;:<>()[\]\\"]/.test(v) && z.string().email().safeParse(v).success;
}

/** Give a supplier who has no email this one. An address already on record is never replaced from here. */
async function saveSupplierEmail(dataId: string, supplierId: string, email: string): Promise<void> {
  if (!isSingleAddress(email)) throw new Error("Enter one email address, for example orders@supplier.com");
  const saved = await query<{ id: string }>(
    `UPDATE suppliers SET email = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND (email IS NULL OR TRIM(email) = '') RETURNING id`,
    [supplierId, dataId, email]
  );
  if (!saved[0]) throw new Error("The address could not be saved to this supplier. Reload, then check the supplier's details.");
}

/**
 * Mark sent and email the supplier a summary (no public link: the PDF is available to signed-in users).
 * `allow.newSupplierEmail` is for the signed-in screen only: an address typed for a supplier with none is saved to the
 * supplier and then used. It is a separate argument so that nothing in a request body can switch it on.
 */
export async function sendPurchaseOrder(
  dataId: string,
  id: string,
  opts: { to?: string | null; message?: string | null } = {},
  allow: { newSupplierEmail?: boolean } = {}
): Promise<{ purchaseOrder: PurchaseOrderDTO; to: string; savedToSupplier: boolean }> {
  const po = await getPurchaseOrder(dataId, id);
  if (!po) throw new Error("Purchase order not found");
  if (po.status === "cancelled") throw new Error("Purchase order is cancelled");
  if (po.items.length === 0) throw new Error("Add at least one line item before sending");
  let supplierEmail = (po.supplier_email ?? "").trim();
  let savedToSupplier = false;
  // The PO (lines, prices, totals) is only ever sent to the supplier on record; `to` may confirm it but not redirect it.
  const requested = opts.to?.trim();
  if (requested && !supplierEmail) {
    if (!allow.newSupplierEmail) throw new Error("No recipient email: add this address to the supplier first");
    await saveSupplierEmail(dataId, po.supplier_id, requested);
    supplierEmail = requested;
    savedToSupplier = true;
  }
  if (requested && requested.toLowerCase() !== supplierEmail.toLowerCase()) throw new Error("Purchase orders can only be sent to the supplier's email on record");
  const markSent = () =>
    query(
      `UPDATE purchase_orders SET status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END, sent_at = COALESCE(sent_at, NOW()), updated_at = NOW()
        WHERE id = $1 AND user_id = $2`,
      [id, dataId]
    );
  // No email on record: the order was placed by phone or in person. It is marked as sent (goods can then be received
  // against it) and nothing is emailed; `to` is returned empty.
  if (!supplierEmail) {
    await markSent();
    void emitEvent(dataId, { type: "purchase_order.sent", entity: "purchase_order", entityId: id, data: { number: po.number, to: "", total_minor: po.total_minor, currency: po.currency, supplier_id: po.supplier_id } });
    return { purchaseOrder: (await getPurchaseOrder(dataId, id)) ?? po, to: "", savedToSupplier };
  }
  const to = supplierEmail;
  const from = await businessName(dataId);
  await markSent();
  const lines = po.items.map((it) => `  • ${it.description} — ${Number(it.qty)} × ${formatMoney(it.unit_minor, po.currency)}`).join("\n");
  await enqueueNotification(dataId, {
    channel: "email",
    recipient: to,
    subject: `Purchase order ${po.number} from ${from}`,
    body:
      `${opts.message?.trim() ? opts.message.trim() + "\n\n" : ""}` +
      `${from} has placed purchase order ${po.number} for ${formatMoney(po.total_minor, po.currency)}.\n\n` +
      `${lines}\n\n` +
      (po.expected_at ? `Expected by ${new Date(po.expected_at).toDateString()}.\n` : "") +
      (po.notes ? `\n${po.notes}\n` : ""),
    data: { kind: "purchase_order", purchase_order_id: id, number: po.number },
  });
  void emitEvent(dataId, { type: "purchase_order.sent", entity: "purchase_order", entityId: id, data: { number: po.number, to, total_minor: po.total_minor, currency: po.currency, supplier_id: po.supplier_id } });
  const out = await getPurchaseOrder(dataId, id);
  return { purchaseOrder: out ?? po, to, savedToSupplier };
}

export async function cancelPurchaseOrder(dataId: string, id: string): Promise<PurchaseOrderDTO> {
  const po = await getPurchaseOrder(dataId, id);
  if (!po) throw new Error("Purchase order not found");
  if (po.status === "received" || po.status === "partially_received") throw new Error("Goods were already received against this order; it cannot be cancelled");
  if (po.status === "cancelled") return po;
  await query(`UPDATE purchase_orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('draft', 'sent')`, [id, dataId]);
  const out = await getPurchaseOrder(dataId, id);
  return out ?? po;
}

/**
 * Close a part-received order short: the rest will never arrive. The order becomes `received` (nothing more can be
 * received against it) and is marked as closed short, with an optional note. Only an order that has received
 * something can be closed short; one with nothing received is cancelled instead. A bill already entered for the
 * full amount is not changed here: edit it or ask the supplier for a credit.
 */
export async function closePurchaseOrderShort(dataId: string, id: string, opts: { note?: string | null } = {}): Promise<PurchaseOrderDTO> {
  const po = await getPurchaseOrder(dataId, id);
  if (!po) throw new Error("Purchase order not found");
  if (po.status === "received" && po.closed_short_at) return po;
  if (po.status !== "partially_received") throw new Error(po.status === "received" ? "This purchase order was received in full" : "Only a part-received purchase order can be closed short (cancel one that has received nothing)");
  const rows = await query<{ id: string }>(
    `UPDATE purchase_orders SET status = 'received', received_at = COALESCE(received_at, NOW()), closed_short_at = NOW(), closed_short_note = $3, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'partially_received' RETURNING id`,
    [id, dataId, opts.note?.trim() ? opts.note.trim().slice(0, 1000) : null]
  );
  if (rows.length === 0) throw new Error("The purchase order changed while closing it; reload and try again");
  const progress = await purchaseOrderProgress(dataId, po);
  const missing = progress.reduce((s, p) => s + Math.max(p.ordered - p.received, 0), 0);
  void emitEvent(dataId, { type: "purchase_order.closed_short", entity: "purchase_order", entityId: id, data: { number: po.number, supplier_id: po.supplier_id, units_not_delivered: missing } });
  return (await getPurchaseOrder(dataId, id)) ?? po;
}

export async function deletePurchaseOrder(dataId: string, id: string): Promise<boolean> {
  const po = await getPurchaseOrder(dataId, id);
  if (!po) return false;
  if (po.status !== "draft") throw new Error("Only draft purchase orders can be deleted; cancel it instead");
  await query(`DELETE FROM purchase_orders WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [id, dataId]);
  return true;
}

// ── receipts ──────────────────────────────────────────────────────────────────

export interface ReceiptRow {
  id: string;
  user_id: string;
  purchase_order_id: string;
  received_at: string;
  lines: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
}

export interface ReceiptDTO {
  id: string;
  purchase_order_id: string;
  received_at: string;
  lines: Array<{ product_id: string; qty: number }>;
  note: string | null;
  created_by: string | null;
  created_at: string;
}

export function parseReceiptLines(raw: string | null | undefined): Array<{ product_id: string; qty: number }> {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object")
      .map((x) => ({ product_id: String(x.product_id ?? ""), qty: Number(x.qty ?? 0) }))
      .filter((x) => x.product_id && x.qty > 0);
  } catch {
    return [];
  }
}

export function toReceiptDTO(r: ReceiptRow): ReceiptDTO {
  return { id: r.id, purchase_order_id: r.purchase_order_id, received_at: r.received_at, lines: parseReceiptLines(r.lines), note: r.note, created_by: r.created_by, created_at: r.created_at };
}

export async function listReceipts(dataId: string, purchaseOrderId: string): Promise<ReceiptDTO[]> {
  const rows = await query<ReceiptRow>(`SELECT * FROM po_receipts WHERE user_id = $1 AND purchase_order_id = $2 ORDER BY received_at ASC, created_at ASC`, [dataId, purchaseOrderId]);
  return rows.map(toReceiptDTO);
}

/** Ordered vs received per product for a PO. */
export async function purchaseOrderProgress(dataId: string, po: PurchaseOrderDTO): Promise<ReceiptProgress[]> {
  const receipts = await listReceipts(dataId, po.id);
  return receiptProgress(orderedByProduct(po.items), receivedByProduct(receipts.map((r) => r.lines)));
}

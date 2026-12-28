import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { adjustStock } from "@/lib/inventory/stock";
import { getProductsByIds } from "@/lib/inventory/products";
import { getPurchaseOrder, listReceipts, type PurchaseOrderDTO, type ReceiptDTO, toReceiptDTO, type ReceiptRow } from "./purchase-orders";
import { addLotsIfTracked } from "@/lib/manufacturing/lots";
import { findDefaultLocationId } from "@/lib/inventory/locations";
import { getBillingSettings } from "@/lib/money/settings";
import { listFxRates } from "@/lib/money/fx";
import { listTaxRates } from "@/lib/money/tax-rates";
import { productUnitCost } from "./costing";
import { orderedByProduct, overReceipts, receiptProgress, receiveStatus, receivedByProduct, weightedAverageCost } from "./pure";

/**
 * Goods receipt against a purchase order.
 *
 *   1. validate lines against what is still outstanding on the PO
 *   2. one `receive` stock movement per line (ref_kind purchase_order) via adjustStock
 *   3. re-cost the product: weighted average of what was on hand and what just arrived,
 *      applied with a conditional UPDATE (cost/on-hand unchanged since we read them) inside withRetry
 *   4. append the receipt row, recompute received-vs-ordered and move the PO status
 */

export const ReceiveLinesSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            product_id: z.string().min(1).max(100),
            qty: z.number().int().min(1).max(1_000_000),
            /** Lot/serial tracked products only: supplier batch code and expiry (auto-coded when omitted). */
            lot_code: z.string().trim().min(1).max(80).optional(),
            expires_at: z.string().datetime({ offset: true }).optional(),
          })
          .strict()
      )
      .min(1)
      .max(200),
    note: z.string().trim().max(1000).nullable().optional(),
    received_at: z.string().datetime({ offset: true }).optional(),
    /** Stock location to receive into (default location when omitted). */
    location_id: z.string().min(1).max(100).nullable().optional(),
  })
  .strict();
export type ReceiveLinesInput = z.infer<typeof ReceiveLinesSchema>;

export class OverReceiptError extends Error {
  readonly code = "OVER_RECEIPT";
  constructor(public readonly details: Array<{ product_id: string; requested: number; remaining: number }>) {
    super(`Receipt exceeds what is outstanding on the order: ${details.map((d) => `${d.product_id} (requested ${d.requested}, remaining ${d.remaining})`).join("; ")}`);
    this.name = "OverReceiptError";
  }
}

class CostRace extends Error {
  code = "40001";
  constructor() {
    super("product cost race (OC000)");
  }
}

/** Weighted-average re-cost after `qty` units arrived at `unitCost`. Race-safe via conditional UPDATE. */
export async function recostProduct(dataId: string, productId: string, qty: number, unitCost: number): Promise<number | null> {
  return withRetry(async () => {
    const p = await queryOne<{ stock_on_hand: number | string; cost_minor: number | string }>(
      `SELECT stock_on_hand, cost_minor FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [productId, dataId]
    );
    if (!p) return null;
    const onHand = Number(p.stock_on_hand);
    const oldCost = Number(p.cost_minor);
    // The receive movement has already landed, so on-hand-before = on-hand-now − qty.
    const next = weightedAverageCost(onHand - qty, oldCost, qty, unitCost);
    const rows = await query<{ id: string }>(
      `UPDATE products SET cost_minor = $3, last_cost_minor = $4, updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND stock_on_hand = $5 AND cost_minor = $6 RETURNING id`,
      [productId, dataId, next, unitCost, onHand, oldCost]
    );
    if (rows.length === 0) throw new CostRace();
    return next;
  }, 6);
}

export interface ReceiveResult {
  purchaseOrder: PurchaseOrderDTO;
  receipt: ReceiptDTO;
  /** Products whose cost changed: id → new weighted average cost. */
  recosted: Record<string, number>;
}

class ReceiptRace extends Error {
  code = "40001";
  constructor() {
    super("purchase order changed while receiving (OC000)");
  }
}

/**
 * Receive against a PO. Two concurrent receipts for the remaining quantity
 * must not both pass the over-receipt check, so the receipt row is appended
 * with a single statement that also claims the PO row (its `updated_at` must
 * still be the value we validated against). A lost claim raises a
 * concurrency conflict and `withRetry` re-reads prior receipts and re-validates.
 */
export async function receivePurchaseOrder(dataId: string, poId: string, input: ReceiveLinesInput, actorId?: string | null): Promise<ReceiveResult> {
  return withRetry(() => receiveOnce(dataId, poId, input, actorId), 5);
}

async function receiveOnce(dataId: string, poId: string, input: ReceiveLinesInput, actorId?: string | null): Promise<ReceiveResult> {
  const po = await getPurchaseOrder(dataId, poId);
  if (!po) throw new Error("Purchase order not found");
  if (po.status === "cancelled") throw new Error("Purchase order is cancelled");
  if (po.status === "received") throw new Error("Purchase order is already fully received");
  if (po.status === "draft") throw new Error("Send the purchase order before receiving against it");

  const ordered = orderedByProduct(po.items);
  if (ordered.size === 0) throw new Error("This purchase order has no lines linked to products, so nothing can be received into stock");
  const prior = await listReceipts(dataId, po.id);
  const received = receivedByProduct(prior.map((r) => r.lines));
  for (const l of input.lines) if (!ordered.has(l.product_id)) throw new Error(`Product ${l.product_id} is not on this purchase order`);
  const over = overReceipts(input.lines, ordered, received);
  if (over.length > 0) throw new OverReceiptError(over);

  const products = await getProductsByIds(dataId, input.lines.map((l) => l.product_id));
  for (const l of input.lines) if (!products.has(l.product_id)) throw new Error(`Product ${l.product_id} no longer exists`);

  // Unit cost per product from the PO lines (first matching line wins): recoverable tax taken out when prices include
  // tax, and converted from the PO currency into the product's currency. A missing exchange rate stops the receipt
  // here, before anything is written, instead of averaging a foreign price into the cost as if it were local.
  const costByProduct = new Map<string, number>();
  {
    const [rates, billing, fx] = await Promise.all([listTaxRates(dataId, { includeInactive: true }).catch(() => []), getBillingSettings(dataId), listFxRates(dataId).catch(() => [])]);
    for (const it of po.items) {
      if (!it.product_id || costByProduct.has(it.product_id)) continue;
      const product = products.get(it.product_id);
      if (!product) continue;
      costByProduct.set(it.product_id, productUnitCost(it, po.currency, product.currency, { inclusive: billing.prices_include_tax, rounding: billing.tax_rounding, rates, fx }));
    }
  }

  // Claim + append atomically: the PO row must be unchanged since we read it (ms precision: JS Dates carry no microseconds).
  const receiptId = randomUUID();
  const claimed = await query<{ id: string }>(
    `WITH claim AS (
       UPDATE purchase_orders SET updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND date_trunc('milliseconds', updated_at) = $3::timestamptz AND status NOT IN ('draft', 'cancelled', 'received')
        RETURNING id
     )
     INSERT INTO po_receipts (id, user_id, purchase_order_id, received_at, lines, note, created_by)
     SELECT $4, $2, $1, $5, $6, $7, $8 FROM claim RETURNING id`,
    [po.id, dataId, new Date(po.updated_at).toISOString(), receiptId, input.received_at ?? new Date().toISOString(), JSON.stringify(input.lines), input.note ?? null, actorId ?? null]
  );
  if (claimed.length === 0) throw new ReceiptRace();

  // Sales not yet in the books are booked at the cost they were made at, before this delivery changes the average.
  await (await import("@/lib/ledger/posting")).postStockBeforeRecost(dataId, input.lines.map((l) => l.product_id));

  const recosted: Record<string, number> = {};
  for (const l of input.lines) {
    await adjustStock(dataId, l.product_id, { kind: "receive", qty: l.qty, ref_kind: "purchase_order", ref_id: po.id, note: `Received on ${po.number}`, location_id: input.location_id ?? null }, actorId ?? null);
    const unitCost = costByProduct.get(l.product_id) ?? 0;
    const next = await recostProduct(dataId, l.product_id, l.qty, unitCost);
    if (next !== null) recosted[l.product_id] = next;
    // Lot/serial tracked products get a lot for what just arrived (no-op for everything else).
    await addLotsIfTracked(dataId, {
      product_id: l.product_id,
      location_id: input.location_id ?? (await findDefaultLocationId(dataId)),
      qty: l.qty,
      cost_minor: unitCost,
      lot_code: l.lot_code ?? null,
      expires_at: l.expires_at ?? null,
      received_at: input.received_at ?? null,
      source: { kind: "purchase_order", id: po.id },
      move: "receive",
      codeHint: po.number,
    }).catch((err) => console.error(`[receiving] lot assignment failed for ${l.product_id}:`, err));
  }

  const all = await listReceipts(dataId, po.id);
  const progress = receiptProgress(ordered, receivedByProduct(all.map((r) => r.lines)));
  const status = receiveStatus(progress) ?? "partially_received";
  await query(
    `UPDATE purchase_orders SET status = $3, received_at = CASE WHEN $3 = 'received' THEN COALESCE(received_at, NOW()) ELSE received_at END, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status NOT IN ('cancelled')`,
    [po.id, dataId, status]
  );
  void emitEvent(dataId, {
    type: "purchase_order.received",
    entity: "purchase_order",
    entityId: po.id,
    data: { number: po.number, status, receipt_id: receiptId, lines: input.lines, complete: status === "received", supplier_id: po.supplier_id },
  });
  const out = await getPurchaseOrder(dataId, po.id);
  const receipt = await queryOne<ReceiptRow>(`SELECT * FROM po_receipts WHERE id = $1`, [receiptId]);
  if (!receipt) throw new Error("Receipt vanished after insert");
  return { purchaseOrder: out ?? po, receipt: toReceiptDTO(receipt), recosted };
}

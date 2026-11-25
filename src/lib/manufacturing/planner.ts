import { z } from "zod";
import { query } from "@/lib/dsql";
import { createPurchaseOrder, parseReceiptLines, type PurchaseOrderDTO } from "@/lib/procurement/purchase-orders";
import { loadActiveBomGraph } from "./boms";
import { kitDefsFor } from "./ledger-hooks";
import { createProductionOrder, type ProductionOrderDTO } from "./production";
import { getManufacturingSettings } from "./settings";
import { expandKitItems, planMrp, type MrpPlan, type PlannerDemand, type PlannerProduct } from "./pure";

/**
 * MRP-lite: gathers open storefront orders (dated demand), reorder points,
 * open production and purchase orders (scheduled supply) and the active BOMs,
 * then runs the pure planner. `applyPlan` turns accepted suggestions into
 * draft production orders and draft purchase orders (one per supplier).
 */

export const PlannerRunSchema = z
  .object({
    /** Extra demand to plan for (make-to-order / forecast). */
    demand: z.array(z.object({ product_id: z.string().min(1).max(100), qty: z.number().int().min(1).max(1_000_000), due_at: z.string().datetime({ offset: true }).nullable().optional() }).strict()).max(500).default([]),
    include_orders: z.boolean().default(true),
  })
  .strict();
export type PlannerRunInput = z.infer<typeof PlannerRunSchema>;

export const PlannerApplySchema = z
  .object({
    production: z.array(z.object({ product_id: z.string().min(1).max(100), qty: z.number().int().min(1).max(1_000_000), due_at: z.string().datetime({ offset: true }).nullable().optional() }).strict()).max(200).default([]),
    purchases: z.array(z.object({ product_id: z.string().min(1).max(100), qty: z.number().int().min(1).max(1_000_000), supplier_id: z.string().max(100).nullable().optional(), unit_cost_minor: z.number().int().min(0).max(1_000_000_000_000).optional(), need_by: z.string().datetime({ offset: true }).nullable().optional() }).strict()).max(500).default([]),
  })
  .strict();
export type PlannerApplyInput = z.infer<typeof PlannerApplySchema>;

/** Tolerant reader for stored line items: only lines linked to a product with a positive quantity. */
function itemLines(raw: string | null): Array<{ product_id: string; qty: number }> {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    if (!Array.isArray(v)) return [];
    return v.flatMap((x) => {
      const r = x as { product_id?: unknown; qty?: unknown };
      const qty = Number(r.qty);
      return typeof r.product_id === "string" && r.product_id && qty > 0 ? [{ product_id: r.product_id, qty }] : [];
    });
  } catch {
    return [];
  }
}

export interface PlannerView extends MrpPlan {
  generated_at: string;
  products: Record<string, { name: string; sku: string | null; supplier_name: string | null }>;
  demand: PlannerDemand[];
}

interface ProductRow {
  id: string;
  name: string;
  sku: string | null;
  track_stock: boolean;
  stock_on_hand: number | string;
  stock_reserved: number | string;
  reorder_point: number | string;
  preferred_supplier_id: string | null;
  supplier_name: string | null;
  cost_minor: number | string;
  last_cost_minor: number | string | null;
}

export async function runPlanner(dataId: string, input: Partial<PlannerRunInput> = {}): Promise<PlannerView> {
  const now = new Date().toISOString();
  const settings = await getManufacturingSettings(dataId);
  const bomsByProduct = await loadActiveBomGraph(dataId);

  // Dated demand: open storefront orders (kits explode into their components) + extra demand.
  let demand: PlannerDemand[] = (input.demand ?? []).map((d) => ({ product_id: d.product_id, qty: d.qty, due_at: d.due_at ?? null, ref: "manual" }));
  const reservedForOrders = new Map<string, number>();
  if (input.include_orders !== false) {
    const orders = await query<{ id: string; number: string; items: string; created_at: string }>(
      `SELECT id, number, items, created_at FROM orders WHERE user_id = $1 AND status IN ('pending_payment', 'paid') AND fulfilled_at IS NULL ORDER BY created_at ASC LIMIT 500`,
      [dataId]
    ).catch(() => []);
    const lines: Array<{ product_id: string; qty: number; ref: string; due: string }> = [];
    for (const o of orders) {
      for (const it of itemLines(o.items)) lines.push({ product_id: it.product_id, qty: Number(it.qty), ref: o.number, due: new Date(o.created_at).toISOString() });
    }
    const kits = await kitDefsFor(dataId, lines.map((l) => l.product_id));
    for (const l of expandKitItems(lines, kits)) {
      const qty = Math.ceil(l.qty);
      demand.push({ product_id: l.product_id, qty, due_at: l.due, ref: l.ref });
      reservedForOrders.set(l.product_id, (reservedForOrders.get(l.product_id) ?? 0) + qty);
    }
  }
  demand = demand.filter((d) => d.qty > 0);

  // Products: every tracked product (bounded) plus anything referenced by demand / BOMs.
  const ids = new Set<string>(demand.map((d) => d.product_id));
  for (const b of bomsByProduct.values()) {
    ids.add(b.product_id);
    for (const l of b.lines) ids.add(l.component_product_id);
  }
  const rows = await query<ProductRow>(
    `SELECT p.id, p.name, p.sku, p.track_stock, p.stock_on_hand, p.stock_reserved, p.reorder_point, p.preferred_supplier_id, s.name AS supplier_name, p.cost_minor, p.last_cost_minor
       FROM products p LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id AND s.user_id = p.user_id AND s.deleted_at IS NULL
      WHERE p.user_id = $1 AND p.deleted_at IS NULL AND (p.id = ANY($2::text[]) OR (p.track_stock = TRUE AND p.active = TRUE AND p.reorder_point > 0))
      LIMIT 2000`,
    [dataId, [...ids]]
  );
  const products = new Map<string, PlannerProduct>();
  const meta: PlannerView["products"] = {};
  for (const r of rows) {
    // Open orders already hold reservations; count them as demand, not as "other" reservations.
    const reservedOther = Math.max(Number(r.stock_reserved) - (reservedForOrders.get(r.id) ?? 0), 0);
    products.set(r.id, {
      id: r.id,
      name: r.name,
      on_hand: Number(r.stock_on_hand),
      reserved_other: reservedOther,
      reorder_point: Number(r.reorder_point),
      track_stock: Boolean(r.track_stock),
      preferred_supplier_id: r.preferred_supplier_id,
      unit_cost_minor: Number(r.last_cost_minor ?? r.cost_minor ?? 0),
    });
    meta[r.id] = { name: r.name, sku: r.sku, supplier_name: r.supplier_name };
  }

  // Scheduled supply: open production orders (remaining good qty) and open purchase orders (not yet received).
  const prod = await query<{ product_id: string; remaining: number | string }>(
    `SELECT product_id, SUM(GREATEST(qty_planned - qty_completed - qty_scrapped, 0)) AS remaining FROM production_orders
      WHERE user_id = $1 AND status IN ('draft', 'released', 'in_progress') GROUP BY product_id`,
    [dataId]
  );
  const pos = await query<{ id: string; items: string }>(`SELECT id, items FROM purchase_orders WHERE user_id = $1 AND status IN ('draft', 'sent', 'partially_received') LIMIT 500`, [dataId]).catch(() => []);
  const receipts = pos.length > 0 ? await query<{ purchase_order_id: string; lines: string }>(`SELECT purchase_order_id, lines FROM po_receipts WHERE user_id = $1 AND purchase_order_id = ANY($2::text[])`, [dataId, pos.map((p) => p.id)]).catch(() => []) : [];
  const poSupply = new Map<string, number>();
  for (const po of pos) for (const it of itemLines(po.items)) poSupply.set(it.product_id, (poSupply.get(it.product_id) ?? 0) + Number(it.qty));
  for (const r of receipts) for (const l of parseReceiptLines(r.lines)) poSupply.set(l.product_id, (poSupply.get(l.product_id) ?? 0) - Number(l.qty));

  const plan = planMrp({
    products,
    bomsByProduct,
    demand,
    scheduledProduction: prod.map((p) => ({ product_id: p.product_id, qty: Number(p.remaining) })),
    scheduledPurchases: [...poSupply].map(([product_id, qty]) => ({ product_id, qty: Math.max(Math.ceil(qty), 0) })),
    now,
    defaultMakeDays: settings.default_make_days,
    defaultBuyDays: settings.default_buy_days,
  });
  return { ...plan, generated_at: now, products: meta, demand };
}

export interface ApplyPlanResult {
  production_orders: ProductionOrderDTO[];
  purchase_orders: PurchaseOrderDTO[];
  skipped: Array<{ product_id: string; reason: string }>;
}

/** One-click create: draft production orders + one draft PO per supplier. */
export async function applyPlan(dataId: string, input: PlannerApplyInput, actorId?: string | null): Promise<ApplyPlanResult> {
  const out: ApplyPlanResult = { production_orders: [], purchase_orders: [], skipped: [] };
  for (const p of input.production) {
    try {
      out.production_orders.push(await createProductionOrder(dataId, { product_id: p.product_id, qty_planned: p.qty, due_at: p.due_at ?? null, source_kind: "planner", assigned_staff_ids: [] }, actorId));
    } catch (err) {
      out.skipped.push({ product_id: p.product_id, reason: err instanceof Error ? err.message : "failed" });
    }
  }
  if (input.purchases.length > 0) {
    const meta = await query<{ id: string; name: string; sku: string | null; preferred_supplier_id: string | null; cost_minor: number | string; last_cost_minor: number | string | null }>(
      `SELECT id, name, sku, preferred_supplier_id, cost_minor, last_cost_minor FROM products WHERE user_id = $1 AND id = ANY($2::text[])`,
      [dataId, input.purchases.map((p) => p.product_id)]
    );
    const by = new Map(meta.map((m) => [m.id, m]));
    const groups = new Map<string, Array<{ product_id: string; qty: number; unit: number; name: string; need_by: string | null }>>();
    for (const p of input.purchases) {
      const m = by.get(p.product_id);
      if (!m) {
        out.skipped.push({ product_id: p.product_id, reason: "Product not found" });
        continue;
      }
      const supplier = p.supplier_id ?? m.preferred_supplier_id;
      if (!supplier) {
        out.skipped.push({ product_id: p.product_id, reason: "No preferred supplier" });
        continue;
      }
      const list = groups.get(supplier) ?? [];
      list.push({ product_id: p.product_id, qty: p.qty, unit: p.unit_cost_minor ?? Number(m.last_cost_minor ?? m.cost_minor ?? 0), name: m.sku ? `${m.name} (${m.sku})` : m.name, need_by: p.need_by ?? null });
      groups.set(supplier, list);
    }
    for (const [supplier, lines] of groups) {
      try {
        const needBy = lines.map((l) => l.need_by).filter((d): d is string => Boolean(d)).sort()[0] ?? null;
        out.purchase_orders.push(
          await createPurchaseOrder(dataId, { supplier_id: supplier, items: lines.map((l) => ({ description: l.name, qty: l.qty, unit_minor: l.unit, tax_rate_bp: 0, product_id: l.product_id })), expected_at: needBy, notes: "Created from the production planner" }, actorId)
        );
      } catch (err) {
        for (const l of lines) out.skipped.push({ product_id: l.product_id, reason: err instanceof Error ? err.message : "failed" });
      }
    }
  }
  return out;
}

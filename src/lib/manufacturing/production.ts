import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { insertInBatches } from "@/lib/db/batch";
import { emitEvent } from "@/lib/events/bus";
import { nextDocNumber } from "@/lib/docs/numbering";
import { likeContains } from "@/lib/like";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { adjustStock, issueAtLocation, isInsufficientStock, releaseAtLocation, reserveAtLocation, resolveLocation } from "@/lib/inventory/stock";
import { availabilityFor } from "@/lib/inventory/levels";
import { findDefaultLocationId } from "@/lib/inventory/locations";
import { recostProduct } from "@/lib/procurement/receiving";
import { createTimeEntry } from "@/lib/finance/time";
import { MfgError } from "./errors";
import { bomToLite, getActiveBom, getBom, loadActiveBomGraph } from "./boms";
import { addLotsIfTracked, consumeLots, trackingFor } from "./lots";
import { getManufacturingSettings } from "./settings";
import {
  absorbCompletion,
  backflushQty,
  checkAvailability,
  componentRequirements,
  PRODUCTION_SOURCES,
  PRODUCTION_STATUSES,
  varianceReport,
  type BomLite,
  type ProductionSource,
  type ProductionStatus,
  type ShortageLine,
  type VarianceReport,
} from "./pure";

/**
 * Production (work) orders.
 *
 *   draft ──release──► released ──issue/operation──► in_progress ──complete(final)──► completed
 *     └──────────────────────────── cancel (releases reservations) ───────────────► cancelled
 *
 * The BOM is frozen on the order (`bom_snapshot`), so later recipe edits do
 * not change what an order consumes. Components are reserved at the order's
 * location on release (same ledger semantics as quotes/orders), issued with
 * conditional stock updates (partial issues allowed, backflush optional) and
 * the finished goods are received at their actual cost
 * (materials issued + labour + overhead) ÷ good units, re-costing the product
 * with the same weighted average that procurement receiving uses.
 * Status transitions are conditional UPDATEs (`WHERE status = <expected>`).
 */

const REF = "production_order";

export const ProductionOrderInputSchema = z
  .object({
    product_id: z.string().min(1).max(100),
    qty_planned: z.number().int().min(1).max(1_000_000),
    bom_id: z.string().min(1).max(100).optional(),
    location_id: z.string().min(1).max(100).nullable().optional(),
    due_at: z.string().datetime({ offset: true }).nullable().optional(),
    source_kind: z.enum(PRODUCTION_SOURCES).default("manual"),
    source_id: z.string().max(100).nullable().optional(),
    assigned_staff_ids: z.array(z.string().min(1).max(100)).max(50).default([]),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .strict();
export type ProductionOrderInput = z.infer<typeof ProductionOrderInputSchema>;

export const ProductionOrderPatchSchema = z
  .object({
    qty_planned: z.number().int().min(1).max(1_000_000).optional(),
    due_at: z.string().datetime({ offset: true }).nullable().optional(),
    assigned_staff_ids: z.array(z.string().min(1).max(100)).max(50).optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  })
  .strict();
export type ProductionOrderPatch = z.infer<typeof ProductionOrderPatchSchema>;

export const ReleaseSchema = z.object({ allow_shortage: z.boolean().default(false) }).strict();
export const IssueSchema = z
  .object({
    /** Omit to issue everything still outstanding. */
    lines: z.array(z.object({ product_id: z.string().min(1).max(100), qty: z.number().int().min(1).max(1_000_000) }).strict()).max(300).optional(),
  })
  .strict();
export const OperationLogSchema = z
  .object({
    seq: z.number().int().min(1).max(10_000),
    staff_id: z.string().max(100).nullable().optional(),
    started_at: z.string().datetime({ offset: true }).optional(),
    ended_at: z.string().datetime({ offset: true }).nullable().optional(),
    minutes: z.number().int().min(1).max(100_000).optional(),
    qty_good: z.number().int().min(0).max(1_000_000).default(0),
    qty_scrap: z.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();
export const OperationStopSchema = z
  .object({
    log_id: z.string().min(1).max(100),
    ended_at: z.string().datetime({ offset: true }).optional(),
    qty_good: z.number().int().min(0).max(1_000_000).default(0),
    qty_scrap: z.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();
export const CompleteSchema = z
  .object({
    qty_good: z.number().int().min(0).max(1_000_000),
    qty_scrap: z.number().int().min(0).max(1_000_000).default(0),
    /** Close the order even if fewer units than planned were made. */
    close: z.boolean().default(false),
    /** Issue outstanding components for this batch automatically (defaults to the org setting). */
    backflush: z.boolean().optional(),
    lot_code: z.string().trim().min(1).max(80).optional(),
    expires_at: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((v) => v.qty_good + v.qty_scrap > 0 || v.close, { message: "Record at least one good or scrapped unit (or close the order)" });

/* ── DTOs ───────────────────────────────────────────────────────────────── */

interface OrderRow {
  id: string;
  user_id: string;
  number: string;
  product_id: string;
  bom_id: string;
  bom_snapshot: string;
  qty_planned: number;
  qty_completed: number;
  qty_scrapped: number;
  location_id: string | null;
  status: ProductionStatus;
  due_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  source_kind: string;
  source_id: string | null;
  assigned_staff_ids: string;
  notes: string | null;
  currency: string;
  material_cost_minor: string | number;
  labour_cost_minor: string | number;
  overhead_cost_minor: string | number;
  cost_absorbed_minor: string | number;
  created_at: string;
  updated_at: string;
  product_name?: string | null;
  product_sku?: string | null;
  location_name?: string | null;
}
interface ConsumptionRow {
  id: string;
  order_id: string;
  component_product_id: string;
  qty_planned: number;
  qty_reserved: number;
  qty_issued: number;
  cost_minor: string | number;
  std_cost_minor: string | number;
  optional: boolean;
  product_name?: string | null;
  product_sku?: string | null;
  track_stock?: boolean | null;
}
interface LogRow {
  id: string;
  order_id: string;
  seq: number;
  name: string | null;
  staff_id: string | null;
  started_at: string;
  ended_at: string | null;
  minutes: number | null;
  qty_good: number;
  qty_scrap: number;
  rate_minor: string | number;
  time_entry_id: string | null;
  staff_name?: string | null;
}

export interface ConsumptionDTO {
  id: string;
  product_id: string;
  product_name: string | null;
  product_sku: string | null;
  qty_planned: number;
  qty_reserved: number;
  qty_issued: number;
  qty_outstanding: number;
  cost_minor: number;
  std_cost_minor: number;
  optional: boolean;
  tracked: boolean;
}
export interface OperationLogDTO {
  id: string;
  seq: number;
  name: string | null;
  staff_id: string | null;
  staff_name: string | null;
  started_at: string;
  ended_at: string | null;
  running: boolean;
  minutes: number | null;
  qty_good: number;
  qty_scrap: number;
  rate_minor: number;
  time_entry_id: string | null;
}
export interface ProductionOrderDTO {
  id: string;
  number: string;
  product_id: string;
  product_name: string | null;
  product_sku: string | null;
  bom_id: string;
  bom: BomLite;
  qty_planned: number;
  qty_completed: number;
  qty_scrapped: number;
  /** Completed ÷ planned, 0..100. */
  progress_pct: number;
  location_id: string | null;
  location_name: string | null;
  status: ProductionStatus;
  due_at: string | null;
  overdue: boolean;
  started_at: string | null;
  completed_at: string | null;
  source_kind: ProductionSource;
  source_id: string | null;
  assigned_staff_ids: string[];
  notes: string | null;
  currency: string;
  material_cost_minor: number;
  labour_cost_minor: number;
  overhead_cost_minor: number;
  cost_absorbed_minor: number;
  created_at: string;
  updated_at: string;
  consumptions?: ConsumptionDTO[];
  operation_logs?: OperationLogDTO[];
  /** Count of required components currently short at the location (list view badge). */
  shortage_count?: number;
}

const iso = (v: string | Date | null): string | null => (v === null || v === undefined ? null : new Date(v).toISOString());

function parseSnapshot(raw: string): BomLite {
  try {
    const v = JSON.parse(raw) as Partial<BomLite>;
    return { id: String(v.id ?? ""), product_id: String(v.product_id ?? ""), kind: v.kind === "phantom" ? "phantom" : "standard", output_qty: Number(v.output_qty ?? 1), yield_pct: Number(v.yield_pct ?? 100), lines: Array.isArray(v.lines) ? v.lines : [], operations: Array.isArray(v.operations) ? v.operations : [] };
  } catch {
    return { id: "", product_id: "", kind: "standard", output_qty: 1, yield_pct: 100, lines: [], operations: [] };
  }
}
function parseIds(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function toOrder(r: OrderRow, now = Date.now()): ProductionOrderDTO {
  const due = iso(r.due_at);
  const status = (PRODUCTION_STATUSES as readonly string[]).includes(r.status) ? r.status : "draft";
  const planned = Number(r.qty_planned);
  const done = Number(r.qty_completed);
  return {
    id: r.id,
    number: r.number,
    product_id: r.product_id,
    product_name: r.product_name ?? null,
    product_sku: r.product_sku ?? null,
    bom_id: r.bom_id,
    bom: parseSnapshot(r.bom_snapshot),
    qty_planned: planned,
    qty_completed: done,
    qty_scrapped: Number(r.qty_scrapped),
    progress_pct: planned > 0 ? Math.min(100, Math.round((done / planned) * 100)) : 0,
    location_id: r.location_id,
    location_name: r.location_name ?? null,
    status,
    due_at: due,
    overdue: Boolean(due && new Date(due).getTime() < now && (status === "draft" || status === "released" || status === "in_progress")),
    started_at: iso(r.started_at),
    completed_at: iso(r.completed_at),
    source_kind: (PRODUCTION_SOURCES as readonly string[]).includes(r.source_kind) ? (r.source_kind as ProductionSource) : "manual",
    source_id: r.source_id,
    assigned_staff_ids: parseIds(r.assigned_staff_ids),
    notes: r.notes,
    currency: r.currency,
    material_cost_minor: Number(r.material_cost_minor),
    labour_cost_minor: Number(r.labour_cost_minor),
    overhead_cost_minor: Number(r.overhead_cost_minor),
    cost_absorbed_minor: Number(r.cost_absorbed_minor),
    created_at: iso(r.created_at) ?? "",
    updated_at: iso(r.updated_at) ?? "",
  };
}
function toConsumption(r: ConsumptionRow): ConsumptionDTO {
  const planned = Number(r.qty_planned);
  const issued = Number(r.qty_issued);
  return {
    id: r.id,
    product_id: r.component_product_id,
    product_name: r.product_name ?? null,
    product_sku: r.product_sku ?? null,
    qty_planned: planned,
    qty_reserved: Number(r.qty_reserved),
    qty_issued: issued,
    qty_outstanding: Math.max(planned - issued, 0),
    cost_minor: Number(r.cost_minor),
    std_cost_minor: Number(r.std_cost_minor),
    optional: Boolean(r.optional),
    tracked: r.track_stock === true,
  };
}
function toLog(r: LogRow): OperationLogDTO {
  return {
    id: r.id,
    seq: Number(r.seq),
    name: r.name,
    staff_id: r.staff_id,
    staff_name: r.staff_name ?? null,
    started_at: iso(r.started_at) ?? "",
    ended_at: iso(r.ended_at),
    running: r.ended_at === null,
    minutes: r.minutes === null ? null : Number(r.minutes),
    qty_good: Number(r.qty_good),
    qty_scrap: Number(r.qty_scrap),
    rate_minor: Number(r.rate_minor),
    time_entry_id: r.time_entry_id,
  };
}

const ORDER_SELECT = `SELECT o.*, p.name AS product_name, p.sku AS product_sku, l.name AS location_name
  FROM production_orders o LEFT JOIN products p ON p.id = o.product_id AND p.user_id = o.user_id LEFT JOIN locations l ON l.id = o.location_id AND l.user_id = o.user_id`;

async function consumptionsFor(dataId: string, orderIds: string[]): Promise<ConsumptionRow[]> {
  if (orderIds.length === 0) return [];
  return query<ConsumptionRow>(
    `SELECT c.*, p.name AS product_name, p.sku AS product_sku, p.track_stock
       FROM production_consumptions c LEFT JOIN products p ON p.id = c.component_product_id AND p.user_id = c.user_id
      WHERE c.user_id = $1 AND c.order_id = ANY($2::text[]) ORDER BY c.created_at ASC, c.component_product_id ASC`,
    [dataId, orderIds]
  );
}

export async function getProductionOrder(dataId: string, id: string, opts: { detail?: boolean } = { detail: true }): Promise<ProductionOrderDTO | null> {
  const r = await queryOne<OrderRow>(`${ORDER_SELECT} WHERE o.user_id = $1 AND o.id = $2`, [dataId, id]);
  if (!r) return null;
  const o = toOrder(r);
  if (opts.detail !== false) {
    o.consumptions = (await consumptionsFor(dataId, [id])).map(toConsumption);
    o.operation_logs = (
      await query<LogRow>(
        `SELECT g.*, s.display_name AS staff_name FROM production_operation_logs g LEFT JOIN staff_profiles s ON s.id = g.staff_id AND s.user_id = g.user_id
          WHERE g.user_id = $1 AND g.order_id = $2 ORDER BY g.seq ASC, g.started_at ASC`,
        [dataId, id]
      ).catch(() => query<LogRow>(`SELECT * FROM production_operation_logs WHERE user_id = $1 AND order_id = $2 ORDER BY seq ASC, started_at ASC`, [dataId, id]))
    ).map(toLog);
  }
  return o;
}

async function mustGet(dataId: string, id: string): Promise<ProductionOrderDTO> {
  const o = await getProductionOrder(dataId, id);
  if (!o) throw new MfgError("not_found", "Production order not found");
  return o;
}

export interface ListProductionOpts {
  status?: string | null;
  productId?: string | null;
  q?: string | null;
  open?: boolean;
  staffId?: string | null;
  limit?: number;
  cursor?: Cursor | null;
  /** Compute shortage badges (one extra availability read for the page). */
  withShortages?: boolean;
}

export async function listProductionOrders(dataId: string, opts: ListProductionOpts = {}): Promise<ProductionOrderDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${ORDER_SELECT} WHERE o.user_id = $1`;
  if (opts.status && (PRODUCTION_STATUSES as readonly string[]).includes(opts.status)) {
    params.push(opts.status);
    sql += ` AND o.status = $${params.length}`;
  }
  if (opts.open) sql += ` AND o.status IN ('draft', 'released', 'in_progress')`;
  if (opts.productId) {
    params.push(opts.productId);
    sql += ` AND o.product_id = $${params.length}`;
  }
  if (opts.staffId) {
    params.push(`%"${opts.staffId.replace(/["\\%_]/g, "")}"%`);
    sql += ` AND o.assigned_staff_ids LIKE $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim()));
    sql += ` AND (o.number ILIKE $${params.length} OR p.name ILIKE $${params.length} OR COALESCE(p.sku, '') ILIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "o." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY ${keysetOrder("o.")} LIMIT $${params.length}`;
  const orders = (await query<OrderRow>(sql, params)).map((r) => toOrder(r));
  if (opts.withShortages) {
    const open = orders.filter((o) => o.status === "draft" || o.status === "released" || o.status === "in_progress");
    const rows = await consumptionsFor(dataId, open.map((o) => o.id));
    const avail = await locationAvailability(dataId, rows.filter((r) => r.track_stock).map((r) => r.component_product_id));
    for (const o of open) {
      const mine = rows.filter((r) => r.order_id === o.id);
      o.shortage_count = shortagesFor(o, mine, avail).filter((s) => !s.optional).length;
    }
  }
  return orders;
}

/* ── availability ───────────────────────────────────────────────────────── */

interface Avail {
  /** product → location → available; key "" = org-wide (legacy single-stock) */
  byLocation: Map<string, Map<string, number>>;
  orgWide: Map<string, number>;
  tracked: Set<string>;
}

async function locationAvailability(dataId: string, productIds: string[]): Promise<Avail> {
  const ids = [...new Set(productIds)];
  const byLocation = new Map<string, Map<string, number>>();
  const orgWide = new Map<string, number>();
  const tracked = new Set<string>();
  if (ids.length === 0) return { byLocation, orgWide, tracked };
  const rows = await query<{ id: string; track_stock: boolean; stock_on_hand: number; stock_reserved: number }>(
    `SELECT id, track_stock, stock_on_hand, stock_reserved FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
    [dataId, ids]
  );
  for (const r of rows) {
    if (!r.track_stock) continue;
    tracked.add(r.id);
    orgWide.set(r.id, Number(r.stock_on_hand) - Number(r.stock_reserved));
  }
  if (await findDefaultLocationId(dataId)) {
    const per = await availabilityFor(dataId, [...tracked]);
    for (const [pid, list] of per) byLocation.set(pid, new Map(list.map((l) => [l.location_id, l.available])));
  }
  return { byLocation, orgWide, tracked };
}

function availableAtFor(a: Avail, productId: string, locationId: string | null): number | null {
  if (!a.tracked.has(productId)) return null;
  if (locationId && a.byLocation.size > 0) return a.byLocation.get(productId)?.get(locationId) ?? 0;
  return a.orgWide.get(productId) ?? 0;
}

function shortagesFor(o: Pick<ProductionOrderDTO, "location_id">, rows: ReadonlyArray<ConsumptionRow>, a: Avail): ShortageLine[] {
  const reqs = rows.map((r) => ({ product_id: r.component_product_id, qty: Math.max(Number(r.qty_planned) - Number(r.qty_issued), 0), optional: Boolean(r.optional) })).filter((r) => r.qty > 0);
  const available = new Map<string, number>();
  for (const r of rows) {
    const at = availableAtFor(a, r.component_product_id, o.location_id);
    // What this order already holds counts as available to it.
    if (at !== null) available.set(r.component_product_id, at + Number(r.qty_reserved));
  }
  return checkAvailability(reqs, available).shortages;
}

export interface ShortageSuggestion {
  product_id: string;
  product_name: string | null;
  short: number;
  optional: boolean;
  /** Other locations holding the component: move it with a stock transfer. */
  transfers: Array<{ from_location_id: string; available: number; qty: number }>;
  /** Remaining after transfers: buy it (preferred supplier, last cost). */
  purchase: { qty: number; supplier_id: string | null; supplier_name: string | null; unit_cost_minor: number } | null;
}
export interface AvailabilityReport {
  ok: boolean;
  location_id: string | null;
  lines: Array<{ product_id: string; product_name: string | null; required: number; issued: number; reserved: number; available: number | null; short: number; optional: boolean }>;
  shortages: ShortageSuggestion[];
}

/** Per-component availability at the order's location with transfer / purchase suggestions for each shortage. */
export async function orderAvailability(dataId: string, orderId: string): Promise<AvailabilityReport> {
  const o = await mustGet(dataId, orderId);
  const rows = await consumptionsFor(dataId, [o.id]);
  const a = await locationAvailability(dataId, rows.map((r) => r.component_product_id));
  const short = shortagesFor(o, rows, a);
  const shortBy = new Map(short.map((s) => [s.product_id, s]));
  const meta = await query<{ id: string; name: string; preferred_supplier_id: string | null; supplier_name: string | null; cost_minor: string | number; last_cost_minor: string | number | null }>(
    `SELECT p.id, p.name, p.preferred_supplier_id, s.name AS supplier_name, p.cost_minor, p.last_cost_minor
       FROM products p LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id AND s.user_id = p.user_id AND s.deleted_at IS NULL
      WHERE p.user_id = $1 AND p.id = ANY($2::text[])`,
    [dataId, short.map((s) => s.product_id)]
  ).catch(() => []);
  const metaBy = new Map(meta.map((m) => [m.id, m]));
  const shortages: ShortageSuggestion[] = short.map((s) => {
    let remaining = s.short;
    const transfers: ShortageSuggestion["transfers"] = [];
    for (const [loc, av] of [...(a.byLocation.get(s.product_id) ?? new Map<string, number>())].sort((x, y) => y[1] - x[1])) {
      if (remaining <= 0) break;
      if (loc === o.location_id || av <= 0) continue;
      const qty = Math.min(av, remaining);
      transfers.push({ from_location_id: loc, available: av, qty });
      remaining -= qty;
    }
    const m = metaBy.get(s.product_id);
    return {
      product_id: s.product_id,
      product_name: m?.name ?? rows.find((r) => r.component_product_id === s.product_id)?.product_name ?? null,
      short: s.short,
      optional: s.optional,
      transfers,
      purchase: remaining > 0 ? { qty: remaining, supplier_id: m?.preferred_supplier_id ?? null, supplier_name: m?.supplier_name ?? null, unit_cost_minor: Number(m?.last_cost_minor ?? m?.cost_minor ?? 0) } : null,
    };
  });
  return {
    ok: short.every((s) => s.optional),
    location_id: o.location_id,
    lines: rows.map((r) => {
      const av = availableAtFor(a, r.component_product_id, o.location_id);
      return {
        product_id: r.component_product_id,
        product_name: r.product_name ?? null,
        required: Number(r.qty_planned),
        issued: Number(r.qty_issued),
        reserved: Number(r.qty_reserved),
        available: av,
        short: shortBy.get(r.component_product_id)?.short ?? 0,
        optional: Boolean(r.optional),
      };
    }),
    shortages,
  };
}

/* ── create / update ────────────────────────────────────────────────────── */

export async function createProductionOrder(dataId: string, input: ProductionOrderInput, actorId?: string | null): Promise<ProductionOrderDTO> {
  const bom = input.bom_id ? await getBom(dataId, input.bom_id) : await getActiveBom(dataId, input.product_id);
  if (!bom) throw new MfgError("no_bom", "This product has no active bill of materials");
  if (bom.product_id !== input.product_id) throw new MfgError("invalid", "The bill of materials belongs to a different product");
  if (bom.status === "archived") throw new MfgError("bad_state", "That bill of materials is archived");
  if (bom.kind === "phantom") throw new MfgError("invalid", "A phantom (kit) bill of materials is not produced; it is consumed as its components when sold");
  if (bom.lines.length === 0) throw new MfgError("invalid", "The bill of materials has no components");
  const location = await resolveLocation(dataId, input.location_id ?? null);
  const snapshot = bomToLite(bom);
  const graph = await loadActiveBomGraph(dataId);
  graph.set(bom.product_id, snapshot);
  const reqs = componentRequirements(snapshot, input.qty_planned, graph);
  const products = await query<{ id: string; cost_minor: string | number; currency: string }>(
    `SELECT id, cost_minor, currency FROM products WHERE user_id = $1 AND id = ANY($2::text[])`,
    [dataId, [input.product_id, ...reqs.map((r) => r.product_id)]]
  );
  const costBy = new Map(products.map((p) => [p.id, Number(p.cost_minor)]));
  const currency = products.find((p) => p.id === input.product_id)?.currency ?? "USD";
  const id = randomUUID();
  const number = await nextDocNumber(dataId, "production_order");
  await query(
    `INSERT INTO production_orders (id, user_id, number, product_id, bom_id, bom_snapshot, qty_planned, location_id, status, due_at, source_kind, source_id, assigned_staff_ids, notes, currency, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'draft', $9, $10, $11, $12, $13, $14, $15)`,
    [id, dataId, number, input.product_id, bom.id, JSON.stringify(snapshot), input.qty_planned, location, input.due_at ?? null, input.source_kind, input.source_id ?? null, JSON.stringify(input.assigned_staff_ids), input.notes ?? null, currency, actorId ?? null]
  );
  await insertInBatches(
    "production_consumptions",
    ["id", "user_id", "order_id", "component_product_id", "qty_planned", "std_cost_minor", "optional"],
    reqs.map((r) => [randomUUID(), dataId, id, r.product_id, r.qty, Math.round(costBy.get(r.product_id) ?? 0), r.optional])
  );
  return mustGet(dataId, id);
}

/** Re-plan a draft order (quantity, due date, crew, notes). Component quantities follow the frozen BOM. */
export async function updateProductionOrder(dataId: string, id: string, patch: ProductionOrderPatch): Promise<ProductionOrderDTO> {
  const o = await mustGet(dataId, id);
  if (o.status === "completed" || o.status === "cancelled") throw new MfgError("bad_state", `A ${o.status} order cannot be edited`);
  if (patch.qty_planned !== undefined && patch.qty_planned !== o.qty_planned) {
    if (o.status !== "draft") throw new MfgError("bad_state", "Quantity can only change while the order is a draft");
    const graph = await loadActiveBomGraph(dataId);
    graph.set(o.product_id, o.bom);
    const reqs = componentRequirements(o.bom, patch.qty_planned, graph);
    for (const r of reqs) {
      await query(`UPDATE production_consumptions SET qty_planned = $4, updated_at = NOW() WHERE user_id = $1 AND order_id = $2 AND component_product_id = $3`, [dataId, id, r.product_id, r.qty]);
    }
  }
  await query(
    `UPDATE production_orders SET qty_planned = $3, due_at = $4, assigned_staff_ids = $5, notes = $6, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
    [id, dataId, patch.qty_planned ?? o.qty_planned, patch.due_at === undefined ? o.due_at : patch.due_at, JSON.stringify(patch.assigned_staff_ids ?? o.assigned_staff_ids), patch.notes === undefined ? o.notes : patch.notes]
  );
  return mustGet(dataId, id);
}

async function transition(dataId: string, id: string, from: readonly ProductionStatus[], to: ProductionStatus, extra = ""): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `UPDATE production_orders SET status = $3, updated_at = NOW()${extra} WHERE id = $1 AND user_id = $2 AND status = ANY($4::text[]) RETURNING id`,
    [id, dataId, to, [...from]]
  );
  return rows.length > 0;
}

/* ── release / reserve ──────────────────────────────────────────────────── */

export interface ReleaseResult {
  order: ProductionOrderDTO;
  availability: AvailabilityReport;
  reserved: Array<{ product_id: string; qty: number }>;
}

/**
 * Release a draft: check every component at the order's location, emit
 * `production.shortage` (and refuse, unless `allow_shortage`) when something
 * required is short, then reserve what the order needs. With allow_shortage
 * the order is released holding whatever is available now.
 */
export async function releaseProductionOrder(dataId: string, id: string, opts: { allowShortage?: boolean; actorId?: string | null } = {}): Promise<ReleaseResult> {
  const o = await mustGet(dataId, id);
  if (o.status !== "draft") throw new MfgError("bad_state", `Only draft orders can be released (this one is ${o.status})`);
  const availability = await orderAvailability(dataId, id);
  if (!availability.ok) {
    void emitEvent(dataId, {
      type: "production.shortage",
      entity: "production_order",
      entityId: o.id,
      data: { number: o.number, product_id: o.product_id, location_id: o.location_id, shortages: availability.shortages.filter((s) => !s.optional).map((s) => ({ product_id: s.product_id, product_name: s.product_name, short: s.short })) },
    });
    if (!opts.allowShortage) {
      throw new MfgError("shortage", `${availability.shortages.filter((s) => !s.optional).length} component(s) are short at this location`, { shortages: availability.shortages });
    }
  }
  if (!(await transition(dataId, id, ["draft"], "released"))) throw new MfgError("bad_state", "The order changed while releasing; reload and try again");
  let reserved: Array<{ product_id: string; qty: number }>;
  try {
    reserved = await reserveComponents(dataId, o.id, o.location_id, opts.actorId ?? null, Boolean(opts.allowShortage));
  } catch (err) {
    // Stock went elsewhere between the check and the reservation: back to draft, not released holding nothing.
    await transition(dataId, id, ["released"], "draft").catch(() => false);
    throw err;
  }
  void emitEvent(dataId, { type: "production.released", entity: "production_order", entityId: o.id, data: { number: o.number, product_id: o.product_id, qty_planned: o.qty_planned, location_id: o.location_id, shortage: !availability.ok, reserved } });
  return { order: await mustGet(dataId, id), availability, reserved };
}

/**
 * Reserve outstanding component quantities at the location (idempotent: only
 * the part not yet reserved or issued). `bestEffort` reserves whatever is
 * available instead of failing. On a hard failure every reservation made by
 * this call is rolled back.
 */
export async function reserveComponents(dataId: string, orderId: string, locationId: string | null, actorId: string | null, bestEffort = false): Promise<Array<{ product_id: string; qty: number }>> {
  const rows = (await consumptionsFor(dataId, [orderId])).filter((r) => r.track_stock);
  const a = bestEffort ? await locationAvailability(dataId, rows.map((r) => r.component_product_id)) : null;
  const done: Array<{ product_id: string; qty: number }> = [];
  try {
    for (const r of rows) {
      let want = Number(r.qty_planned) - Number(r.qty_issued) - Number(r.qty_reserved);
      if (a) want = Math.min(want, Math.max(availableAtFor(a, r.component_product_id, locationId) ?? 0, 0));
      if (want <= 0) continue;
      try {
        await reserveAtLocation(dataId, r.component_product_id, want, locationId, { kind: REF, id: orderId, note: "Production order released", actorId });
      } catch (err) {
        if (r.optional && isInsufficientStock(err)) continue;
        throw err;
      }
      await query(`UPDATE production_consumptions SET qty_reserved = qty_reserved + $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, dataId, want]);
      done.push({ product_id: r.component_product_id, qty: want });
    }
  } catch (err) {
    for (const d of done) {
      await releaseAtLocation(dataId, d.product_id, d.qty, locationId, { kind: REF, id: orderId, note: "Rolled back: reservation failed" }).catch(() => undefined);
      await query(`UPDATE production_consumptions SET qty_reserved = GREATEST(qty_reserved - $4, 0), updated_at = NOW() WHERE user_id = $1 AND order_id = $2 AND component_product_id = $3`, [dataId, orderId, d.product_id, d.qty]).catch(() => undefined);
    }
    throw err;
  }
  return done;
}

async function releaseReservations(dataId: string, o: ProductionOrderDTO, note: string): Promise<void> {
  for (const r of await consumptionsFor(dataId, [o.id])) {
    const held = Number(r.qty_reserved);
    if (held <= 0) continue;
    const claimed = await query<{ id: string }>(`UPDATE production_consumptions SET qty_reserved = 0, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND qty_reserved = $3 RETURNING id`, [r.id, dataId, held]);
    if (claimed.length === 0) continue;
    await releaseAtLocation(dataId, r.component_product_id, held, o.location_id, { kind: REF, id: o.id, note });
  }
}

/* ── issue materials ────────────────────────────────────────────────────── */

class IssueRace extends Error {
  code = "40001";
  constructor() {
    super("consumption row changed while issuing (OC000)");
  }
}

export interface IssueResult {
  order: ProductionOrderDTO;
  issued: Array<{ product_id: string; qty: number; cost_minor: number }>;
}

/**
 * Issue components to the order (partial issues allowed; omit lines to issue
 * everything outstanding). Each line: one conditional stock decrement at the
 * location that also clears the order's own reservation, the cost at issue
 * (current weighted-average cost) added to the order, and lot picks (FEFO)
 * for tracked components. Over-issue beyond the plan is allowed (extra scrap)
 * and shows up in the variance report.
 */
export async function issueMaterials(dataId: string, id: string, lines: Array<{ product_id: string; qty: number }> | null, actorId?: string | null): Promise<IssueResult> {
  const o = await mustGet(dataId, id);
  if (o.status !== "released" && o.status !== "in_progress") throw new MfgError("bad_state", "Release the order before issuing materials");
  const rows = await consumptionsFor(dataId, [o.id]);
  const wanted = lines ?? rows.map((r) => ({ product_id: r.component_product_id, qty: Math.max(Number(r.qty_planned) - Number(r.qty_issued), 0) })).filter((l) => l.qty > 0);
  for (const l of wanted) if (!rows.some((r) => r.component_product_id === l.product_id)) throw new MfgError("invalid", `Product ${l.product_id} is not a component of this order`);
  const lotTracked = await trackingFor(dataId, wanted.map((w) => w.product_id));
  const issued: IssueResult["issued"] = [];
  for (const l of wanted) {
    await withRetry(async () => {
      const r = await queryOne<ConsumptionRow & { cost_now: string | number; track_stock: boolean }>(
        `SELECT c.*, p.cost_minor AS cost_now, p.track_stock FROM production_consumptions c LEFT JOIN products p ON p.id = c.component_product_id AND p.user_id = c.user_id
          WHERE c.user_id = $1 AND c.order_id = $2 AND c.component_product_id = $3`,
        [dataId, o.id, l.product_id]
      );
      if (!r) throw new MfgError("invalid", "Component not on this order");
      const held = Math.min(Number(r.qty_reserved), l.qty);
      const cost = Math.round(Number(r.cost_now ?? 0) * l.qty);
      // Claim the row first so two concurrent issues cannot both spend the same reservation.
      const claimed = await query<{ id: string }>(
        `UPDATE production_consumptions SET qty_issued = qty_issued + $4, qty_reserved = qty_reserved - $5, cost_minor = cost_minor + $6, updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND qty_reserved = $3 AND qty_issued = $7 RETURNING id`,
        [r.id, dataId, Number(r.qty_reserved), l.qty, held, cost, Number(r.qty_issued)]
      );
      if (claimed.length === 0) throw new IssueRace();
      if (r.track_stock) {
        try {
          await issueAtLocation(dataId, l.product_id, l.qty, o.location_id, held, { kind: REF, id: o.id, note: `Issued to ${o.number}`, actorId });
        } catch (err) {
          await query(`UPDATE production_consumptions SET qty_issued = qty_issued - $3, qty_reserved = qty_reserved + $4, cost_minor = cost_minor - $5, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, dataId, l.qty, held, cost]);
          throw err;
        }
        if (lotTracked.has(l.product_id)) await consumeLots(dataId, l.product_id, o.location_id, l.qty, { kind: REF, id: o.id }, "issue");
      }
      await query(`UPDATE production_orders SET material_cost_minor = material_cost_minor + $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [o.id, dataId, cost]);
      issued.push({ product_id: l.product_id, qty: l.qty, cost_minor: cost });
    }, 5);
  }
  await transition(dataId, o.id, ["released"], "in_progress", ", started_at = COALESCE(started_at, NOW())");
  return { order: await mustGet(dataId, o.id), issued };
}

/* ── operations (labour) ────────────────────────────────────────────────── */

async function operationRate(dataId: string, o: ProductionOrderDTO, seq: number, staffId: string | null): Promise<{ name: string; rate: number }> {
  if (staffId && !(await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE id = $1 AND user_id = $2`, [staffId, dataId]))) throw new MfgError("not_found", "Staff member not found");
  const op = o.bom.operations.find((x) => x.seq === seq);
  let rate = op ? Number(op.labour_rate_minor) : 0;
  if (rate <= 0 && staffId) {
    const s = await queryOne<{ hourly_rate_minor: string | number }>(`SELECT hourly_rate_minor FROM staff_profiles WHERE id = $1 AND user_id = $2`, [staffId, dataId]).catch(() => null);
    rate = Number(s?.hourly_rate_minor ?? 0);
  }
  return { name: op?.name ?? `Operation ${seq}`, rate };
}

async function postLabour(dataId: string, o: ProductionOrderDTO, logId: string, seq: number, name: string, staffId: string | null, startedAt: string, minutes: number, rate: number, actorId: string | null): Promise<void> {
  const entry = await createTimeEntry(
    dataId,
    { member_id: actorId ?? null, ref_kind: REF, ref_id: o.id, description: `${o.number} · ${seq} ${name}`, started_at: startedAt, minutes, rate_minor: rate, currency: o.currency, billable: false },
    actorId
  );
  if (staffId) await query(`UPDATE time_entries SET staff_id = $3 WHERE id = $1 AND user_id = $2`, [entry.id, dataId, staffId]).catch(() => undefined);
  await query(`UPDATE production_operation_logs SET time_entry_id = $3 WHERE id = $1 AND user_id = $2`, [logId, dataId, entry.id]);
  const cost = Math.round((minutes / 60) * rate);
  await query(`UPDATE production_orders SET labour_cost_minor = labour_cost_minor + $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [o.id, dataId, cost]);
}

function assertWorkable(o: ProductionOrderDTO): void {
  if (o.status !== "released" && o.status !== "in_progress") throw new MfgError("bad_state", "Operations can only be logged on released or in-progress orders");
}

/** Record a finished operation (labour time → time entry + order labour cost). */
export async function recordOperation(dataId: string, id: string, input: z.infer<typeof OperationLogSchema>, actorId?: string | null): Promise<ProductionOrderDTO> {
  const o = await mustGet(dataId, id);
  assertWorkable(o);
  const started = input.started_at ?? new Date(Date.now() - (input.minutes ?? 0) * 60_000).toISOString();
  let minutes = input.minutes ?? null;
  if (minutes === null && input.ended_at) minutes = Math.round((new Date(input.ended_at).getTime() - new Date(started).getTime()) / 60_000);
  if (minutes === null || minutes <= 0) throw new MfgError("invalid", "Give minutes, or an end time after the start time");
  const ended = input.ended_at ?? new Date(new Date(started).getTime() + minutes * 60_000).toISOString();
  const { name, rate } = await operationRate(dataId, o, input.seq, input.staff_id ?? null);
  const logId = randomUUID();
  await query(
    `INSERT INTO production_operation_logs (id, user_id, order_id, seq, name, staff_id, started_at, ended_at, minutes, qty_good, qty_scrap, rate_minor, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [logId, dataId, o.id, input.seq, name, input.staff_id ?? null, started, ended, minutes, input.qty_good, input.qty_scrap, rate, actorId ?? null]
  );
  await postLabour(dataId, o, logId, input.seq, name, input.staff_id ?? null, started, minutes, rate, actorId ?? null);
  await transition(dataId, o.id, ["released"], "in_progress", ", started_at = COALESCE(started_at, NOW())");
  return mustGet(dataId, id);
}

/** Shop floor: start a running operation (one running log per staff member). */
export async function startOperation(dataId: string, id: string, input: { seq: number; staff_id?: string | null }, actorId?: string | null): Promise<OperationLogDTO> {
  const o = await mustGet(dataId, id);
  assertWorkable(o);
  const staff = input.staff_id ?? null;
  const { name, rate } = await operationRate(dataId, o, input.seq, staff);
  const logId = randomUUID();
  const who = staff ?? actorId ?? null;
  const inserted = await query<{ id: string }>(
    `INSERT INTO production_operation_logs (id, user_id, order_id, seq, name, staff_id, started_at, rate_minor, created_by)
     SELECT $1, $2, $3, $4, $5, $6, NOW(), $7, $8
      WHERE NOT EXISTS (SELECT 1 FROM production_operation_logs WHERE user_id = $2 AND ended_at IS NULL AND COALESCE(staff_id, created_by) = $9)
     RETURNING id`,
    [logId, dataId, o.id, input.seq, name, staff, rate, actorId ?? null, who]
  );
  if (inserted.length === 0) throw new MfgError("conflict", "An operation is already running for this person; stop it first");
  await transition(dataId, o.id, ["released"], "in_progress", ", started_at = COALESCE(started_at, NOW())");
  const row = await queryOne<LogRow>(`SELECT * FROM production_operation_logs WHERE id = $1 AND user_id = $2`, [logId, dataId]);
  if (!row) throw new Error("Operation log vanished after insert");
  return toLog(row);
}

/** Shop floor: stop a running operation with good/scrap counts; posts the labour. */
export async function stopOperation(dataId: string, id: string, input: z.infer<typeof OperationStopSchema>, actorId?: string | null): Promise<OperationLogDTO> {
  const o = await mustGet(dataId, id);
  const log = await queryOne<LogRow>(`SELECT * FROM production_operation_logs WHERE id = $1 AND user_id = $2 AND order_id = $3`, [input.log_id, dataId, o.id]);
  if (!log) throw new MfgError("not_found", "Operation log not found");
  if (log.ended_at) return toLog(log);
  const end = input.ended_at ?? new Date().toISOString();
  const minutes = Math.max(1, Math.round((new Date(end).getTime() - new Date(log.started_at).getTime()) / 60_000));
  const claimed = await query<{ id: string }>(
    `UPDATE production_operation_logs SET ended_at = $3, minutes = $4, qty_good = $5, qty_scrap = $6 WHERE id = $1 AND user_id = $2 AND ended_at IS NULL RETURNING id`,
    [log.id, dataId, end, minutes, input.qty_good, input.qty_scrap]
  );
  if (claimed.length > 0) await postLabour(dataId, o, log.id, Number(log.seq), log.name ?? `Operation ${log.seq}`, log.staff_id, new Date(log.started_at).toISOString(), minutes, Number(log.rate_minor), actorId ?? null);
  const row = await queryOne<LogRow>(`SELECT * FROM production_operation_logs WHERE id = $1 AND user_id = $2`, [log.id, dataId]);
  return toLog(row ?? log);
}

/** Shop floor: open orders for a staff member (or everyone) with their running logs. */
export async function floorQueue(dataId: string, staffId: string | null): Promise<ProductionOrderDTO[]> {
  const orders = await listProductionOrders(dataId, { open: true, staffId, limit: 50 });
  const active = orders.filter((o) => o.status === "released" || o.status === "in_progress");
  const out: ProductionOrderDTO[] = [];
  for (const o of active) {
    const d = await getProductionOrder(dataId, o.id);
    if (d) out.push(d);
  }
  return out;
}

/* ── complete ───────────────────────────────────────────────────────────── */

class CompleteRace extends Error {
  code = "40001";
  constructor() {
    super("production order changed while completing (OC000)");
  }
}

export interface CompleteResult {
  order: ProductionOrderDTO;
  received: number;
  scrapped: number;
  unit_cost_minor: number;
  absorbed_minor: number;
  /** Product's weighted-average cost after the receipt. */
  product_cost_minor: number | null;
  lot_ids: string[];
  final: boolean;
}

/**
 * Record a (partial) completion. Optional backflush issues the components
 * this batch needs first. Then the completion is claimed with a conditional
 * UPDATE on the quantities, good units are received into stock at the
 * location at their actual cost and the product is re-costed (weighted
 * average, as procurement receiving does). Lot-tracked products get a lot.
 * The final completion (plan met, or `close`) absorbs any remaining cost,
 * releases leftover reservations and marks the order completed.
 */
export async function completeProductionOrder(dataId: string, id: string, input: z.infer<typeof CompleteSchema>, actorId?: string | null): Promise<CompleteResult> {
  let o = await mustGet(dataId, id);
  if (o.status !== "released" && o.status !== "in_progress") throw new MfgError("bad_state", "Only released or in-progress orders can be completed");
  const settings = await getManufacturingSettings(dataId);
  const good = input.qty_good;
  const scrap = input.qty_scrap;
  const doneBefore = o.qty_completed + o.qty_scrapped;
  const doneAfter = doneBefore + good + scrap;
  const final = input.close || o.qty_completed + good >= o.qty_planned;

  if (input.backflush ?? settings.backflush) {
    const rows = await consumptionsFor(dataId, [o.id]);
    const lines = rows
      .filter((r) => !r.optional)
      .map((r) => ({ product_id: r.component_product_id, qty: backflushQty(Number(r.qty_planned), Number(r.qty_issued), final ? Math.max(doneAfter, o.qty_planned) : doneAfter, o.qty_planned) }))
      .filter((l) => l.qty > 0);
    if (lines.length > 0) o = (await issueMaterials(dataId, o.id, lines, actorId)).order;
  }

  const rows = await consumptionsFor(dataId, [o.id]);
  const req = rows.filter((r) => !r.optional);
  const plannedSum = req.reduce((s, r) => s + Number(r.qty_planned), 0);
  const issuedSum = req.reduce((s, r) => s + Number(r.qty_issued), 0);
  const cost = absorbCompletion({
    good,
    scrap,
    qty_planned: o.qty_planned,
    done_before: doneBefore,
    material_minor: o.material_cost_minor,
    labour_minor: o.labour_cost_minor,
    overhead_pct: settings.overhead_pct,
    absorbed_minor: o.cost_absorbed_minor,
    issued_fraction: plannedSum > 0 ? issuedSum / plannedSum : 1,
    final,
  });

  const claimed = await withRetry(async () => {
    const rowsU = await query<{ id: string }>(
      `UPDATE production_orders SET qty_completed = qty_completed + $5, qty_scrapped = qty_scrapped + $6, cost_absorbed_minor = cost_absorbed_minor + $7, overhead_cost_minor = $8,
              status = CASE WHEN $9::boolean THEN 'completed' ELSE 'in_progress' END,
              completed_at = CASE WHEN $9::boolean THEN NOW() ELSE completed_at END, started_at = COALESCE(started_at, NOW()), updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND qty_completed = $3 AND qty_scrapped = $4 AND status IN ('released', 'in_progress') RETURNING id`,
      [o.id, dataId, o.qty_completed, o.qty_scrapped, good, scrap, cost.absorb_minor, cost.overhead_minor, final]
    );
    if (rowsU.length === 0) throw new CompleteRace();
    return true;
  }, 3).catch((err) => {
    if (err instanceof CompleteRace) throw new MfgError("conflict", "The order changed while completing; reload and try again");
    throw err;
  });
  void claimed;

  let productCost: number | null = null;
  let lotIds: string[] = [];
  if (good > 0) {
    // Sales not yet in the books are booked at the cost they were made at, before this batch changes the average.
    await (await import("@/lib/ledger/posting")).postStockBeforeRecost(dataId, [o.product_id]);
    await adjustStock(dataId, o.product_id, { kind: "receive", qty: good, ref_kind: REF, ref_id: o.id, note: `Produced on ${o.number}`, location_id: o.location_id }, actorId ?? null);
    productCost = await recostProduct(dataId, o.product_id, good, cost.unit_cost_minor);
    lotIds = await addLotsIfTracked(dataId, {
      product_id: o.product_id,
      location_id: o.location_id ?? (await findDefaultLocationId(dataId)),
      qty: good,
      cost_minor: cost.unit_cost_minor,
      lot_code: input.lot_code ?? null,
      expires_at: input.expires_at ?? null,
      source: { kind: REF, id: o.id },
      move: "produce",
      codeHint: o.number,
    });
  }
  if (final) await releaseReservations(dataId, o, "Production order completed");
  const out = await mustGet(dataId, o.id);
  void emitEvent(dataId, {
    type: "production.completed",
    entity: "production_order",
    entityId: o.id,
    data: { number: o.number, product_id: o.product_id, qty_good: good, qty_scrap: scrap, final, unit_cost_minor: cost.unit_cost_minor, absorbed_minor: cost.absorb_minor, currency: o.currency, qty_completed: out.qty_completed, qty_planned: o.qty_planned, lot_ids: lotIds },
  });
  return { order: out, received: good, scrapped: scrap, unit_cost_minor: cost.unit_cost_minor, absorbed_minor: cost.absorb_minor, product_cost_minor: productCost, lot_ids: lotIds, final };
}

/** Cancel: releases every reservation. Materials already issued stay consumed (work in progress written off). */
export async function cancelProductionOrder(dataId: string, id: string): Promise<ProductionOrderDTO> {
  const o = await mustGet(dataId, id);
  if (o.status === "completed") throw new MfgError("bad_state", "Completed orders cannot be cancelled");
  if (o.status === "cancelled") return o;
  if (!(await transition(dataId, id, ["draft", "released", "in_progress"], "cancelled"))) throw new MfgError("bad_state", "The order changed while cancelling; reload and try again");
  await releaseReservations(dataId, o, "Production order cancelled");
  return mustGet(dataId, id);
}

/** Planned vs actual material, labour and yield. */
export async function productionVariance(dataId: string, id: string): Promise<VarianceReport & { currency: string; number: string }> {
  const o = await mustGet(dataId, id);
  const v = varianceReport({
    qty_planned: o.qty_planned,
    qty_completed: o.qty_completed,
    qty_scrapped: o.qty_scrapped,
    yield_pct: o.bom.yield_pct,
    components: (o.consumptions ?? []).map((c) => ({ product_id: c.product_id, qty_planned: c.qty_planned, qty_issued: c.qty_issued, std_cost_minor: c.std_cost_minor, cost_minor: c.cost_minor })),
    operations: o.bom.operations,
    logs: (o.operation_logs ?? []).filter((l) => !l.running).map((l) => ({ seq: l.seq, minutes: l.minutes, rate_minor: l.rate_minor })),
  });
  return { ...v, currency: o.currency, number: o.number };
}

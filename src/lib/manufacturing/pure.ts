/**
 * Pure (client-safe) manufacturing maths: BOM explosion and cost roll-up,
 * component requirements, availability/shortage checks, kit availability and
 * expansion, FEFO/FIFO lot picking, completion costing, variance and the
 * MRP-lite planner. No DB imports: everything here is unit-tested in isolation.
 */

export const BOM_STATUSES = ["draft", "active", "archived"] as const;
export type BomStatus = (typeof BOM_STATUSES)[number];
export const BOM_KINDS = ["standard", "phantom"] as const;
export type BomKind = (typeof BOM_KINDS)[number];

export const PRODUCTION_STATUSES = ["draft", "released", "in_progress", "completed", "cancelled"] as const;
export type ProductionStatus = (typeof PRODUCTION_STATUSES)[number];
export const PRODUCTION_STATUS_LABELS: Record<ProductionStatus, string> = {
  draft: "Draft",
  released: "Released",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
};
export const PRODUCTION_SOURCES = ["manual", "order", "reorder", "planner"] as const;
export type ProductionSource = (typeof PRODUCTION_SOURCES)[number];

export const TRACKING_MODES = ["none", "lot", "serial"] as const;
export type TrackingMode = (typeof TRACKING_MODES)[number];
export function normaliseTracking(v: unknown): TrackingMode {
  return v === "lot" || v === "serial" ? v : "none";
}

export const MAX_BOM_DEPTH = 8;

/* ── BOM shapes ─────────────────────────────────────────────────────────── */

export interface BomLineLite {
  component_product_id: string;
  /** Quantity per output batch (`output_qty` units of the finished good). */
  qty: number;
  scrap_pct: number;
  optional?: boolean;
  unit?: string | null;
}
export interface BomOperationLite {
  seq: number;
  name: string;
  work_center?: string | null;
  setup_min: number;
  run_min_per_unit: number;
  /** Labour rate per hour, minor units. */
  labour_rate_minor: number;
  instructions?: string | null;
}
export interface BomLite {
  id: string;
  product_id: string;
  kind?: BomKind;
  output_qty: number;
  yield_pct: number;
  lines: readonly BomLineLite[];
  operations: readonly BomOperationLite[];
}

export class BomCycleError extends Error {
  readonly code = "bom_cycle";
  constructor(public readonly path: string[]) {
    super(`Bill of materials contains a cycle: ${path.join(" → ")}`);
    this.name = "BomCycleError";
  }
}
export function isBomCycle(e: unknown): e is BomCycleError {
  return e instanceof BomCycleError || (e instanceof Error && e.name === "BomCycleError");
}

/* ── cost roll-up ───────────────────────────────────────────────────────── */

export interface CostNode {
  product_id: string;
  /** Quantity of this component per ONE unit of its parent's good output (scrap included). */
  qty_per_parent: number;
  /** Rolled-up unit cost of this component (minor units, unrounded). */
  unit_cost_minor: number;
  /** qty_per_parent × unit cost. */
  extended_minor: number;
  /** "make" when the component has its own BOM that was exploded. */
  source: "buy" | "make";
  optional: boolean;
  depth: number;
  children: CostNode[];
}

export interface CostRollup {
  product_id: string;
  bom_id: string | null;
  /** Per batch (output_qty units before yield loss). */
  material_minor: number;
  labour_minor: number;
  overhead_minor: number;
  total_minor: number;
  /** Good units per batch = output_qty × yield. */
  good_units: number;
  unit_cost_minor: number;
  labour_minutes: number;
  tree: CostNode[];
  warnings: string[];
}

export interface RollupOpts {
  /** Overhead as a percentage of material + labour. */
  overheadPct?: number;
  maxDepth?: number;
}

function clampPct(v: number, max = 100): number {
  return Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : 0;
}
function goodUnits(bom: Pick<BomLite, "output_qty" | "yield_pct">): number {
  const y = clampPct(Number(bom.yield_pct) || 100) || 100;
  return Math.max(Number(bom.output_qty) || 1, 0.0001) * (y / 100);
}

/** Labour for one batch: Σ (setup + run × output_qty) minutes × hourly rate. */
export function batchLabour(bom: Pick<BomLite, "output_qty" | "operations">, units = Number(bom.output_qty) || 1): { minutes: number; cost_minor: number } {
  let minutes = 0;
  let cost = 0;
  for (const op of bom.operations) {
    const m = Math.max(Number(op.setup_min) || 0, 0) + Math.max(Number(op.run_min_per_unit) || 0, 0) * units;
    minutes += m;
    cost += (m / 60) * Math.max(Number(op.labour_rate_minor) || 0, 0);
  }
  return { minutes, cost_minor: cost };
}

interface UnitCost {
  unit: number;
  node_children: CostNode[];
  made: boolean;
}

/**
 * Multi-level cost roll-up for the product's BOM. Components that have their
 * own BOM are exploded (their unit cost = the sub-assembly's rolled-up cost);
 * leaves use the product's weighted-average cost. A cycle throws BomCycleError;
 * past `maxDepth` a sub-assembly is costed as a bought item with a warning.
 */
export function rollUpCost(
  productId: string,
  bomsByProduct: ReadonlyMap<string, BomLite>,
  costs: ReadonlyMap<string, number>,
  opts: RollupOpts = {}
): CostRollup {
  const overheadPct = clampPct(opts.overheadPct ?? 0, 1000);
  const maxDepth = Math.min(Math.max(opts.maxDepth ?? MAX_BOM_DEPTH, 1), 20);
  const warnings: string[] = [];
  const memo = new Map<string, UnitCost>();

  const unitCostOf = (pid: string, path: string[], depth: number): UnitCost => {
    if (path.includes(pid)) throw new BomCycleError([...path, pid]);
    const bom = bomsByProduct.get(pid);
    if (!bom) return { unit: Math.max(costs.get(pid) ?? 0, 0), node_children: [], made: false };
    if (depth >= maxDepth) {
      warnings.push(`Depth cap (${maxDepth}) reached at ${pid}; costed at its stock cost`);
      return { unit: Math.max(costs.get(pid) ?? 0, 0), node_children: [], made: false };
    }
    const cached = memo.get(pid);
    if (cached) return cached;
    const good = goodUnits(bom);
    const children: CostNode[] = [];
    let material = 0;
    for (const l of bom.lines) {
      const sub = unitCostOf(l.component_product_id, [...path, pid], depth + 1);
      const perBatch = Math.max(Number(l.qty) || 0, 0) * (1 + clampPct(Number(l.scrap_pct) || 0, 1000) / 100);
      const ext = perBatch * sub.unit;
      material += ext;
      children.push({
        product_id: l.component_product_id,
        qty_per_parent: perBatch / good,
        unit_cost_minor: sub.unit,
        extended_minor: ext / good,
        source: sub.made ? "make" : "buy",
        optional: Boolean(l.optional),
        depth: depth + 1,
        children: sub.node_children,
      });
    }
    const labour = batchLabour(bom).cost_minor;
    const overhead = ((material + labour) * overheadPct) / 100;
    const out: UnitCost = { unit: (material + labour + overhead) / good, node_children: children, made: true };
    memo.set(pid, out);
    return out;
  };

  const bom = bomsByProduct.get(productId);
  if (!bom) {
    const unit = Math.max(costs.get(productId) ?? 0, 0);
    return { product_id: productId, bom_id: null, material_minor: 0, labour_minor: 0, overhead_minor: 0, total_minor: 0, good_units: 0, unit_cost_minor: Math.round(unit), labour_minutes: 0, tree: [], warnings: ["No bill of materials"] };
  }
  const top = unitCostOf(productId, [], 0);
  const good = goodUnits(bom);
  let material = 0;
  for (const c of top.node_children) material += c.extended_minor * good;
  const labour = batchLabour(bom);
  const overhead = ((material + labour.cost_minor) * overheadPct) / 100;
  const total = material + labour.cost_minor + overhead;
  return {
    product_id: productId,
    bom_id: bom.id,
    material_minor: Math.round(material),
    labour_minor: Math.round(labour.cost_minor),
    overhead_minor: Math.round(overhead),
    total_minor: Math.round(total),
    good_units: good,
    unit_cost_minor: Math.round(total / good),
    labour_minutes: Math.round(labour.minutes * 100) / 100,
    tree: top.node_children,
    warnings,
  };
}

/** Throws BomCycleError when `productId`'s BOM (through any sub-assembly) reaches itself. */
export function assertNoCycle(productId: string, bomsByProduct: ReadonlyMap<string, BomLite>, maxDepth = 50): void {
  const walk = (pid: string, path: string[]): void => {
    if (path.includes(pid)) throw new BomCycleError([...path, pid]);
    if (path.length > maxDepth) return;
    const bom = bomsByProduct.get(pid);
    if (!bom) return;
    for (const l of bom.lines) walk(l.component_product_id, [...path, pid]);
  };
  walk(productId, []);
}

/* ── requirements + availability ────────────────────────────────────────── */

export interface Requirement {
  product_id: string;
  qty: number;
  optional: boolean;
}

/**
 * Whole-unit component requirements to make `qtyPlanned` good units. Yield
 * loss and per-line scrap are added; fractional needs round up (stock is
 * counted in whole units). Components whose own BOM is a *phantom* are
 * exploded into their components (multi-level) with a cycle guard and depth cap.
 */
export function componentRequirements(
  bom: BomLite,
  qtyPlanned: number,
  bomsByProduct: ReadonlyMap<string, BomLite> = new Map(),
  maxDepth = MAX_BOM_DEPTH
): Requirement[] {
  const raw = new Map<string, { qty: number; optional: boolean }>();
  const add = (pid: string, qty: number, optional: boolean) => {
    const cur = raw.get(pid);
    if (cur) {
      cur.qty += qty;
      cur.optional = cur.optional && optional;
    } else raw.set(pid, { qty, optional });
  };
  const walk = (b: BomLite, units: number, path: string[], depth: number, optionalBranch: boolean) => {
    const factor = units / goodUnits(b);
    for (const l of b.lines) {
      const need = Math.max(Number(l.qty) || 0, 0) * factor * (1 + clampPct(Number(l.scrap_pct) || 0, 1000) / 100);
      if (need <= 0) continue;
      const optional = optionalBranch || Boolean(l.optional);
      const sub = bomsByProduct.get(l.component_product_id);
      if (sub && sub.kind === "phantom" && sub.lines.length > 0) {
        if (path.includes(l.component_product_id) || l.component_product_id === b.product_id) throw new BomCycleError([...path, b.product_id, l.component_product_id]);
        if (depth < maxDepth) {
          walk(sub, need, [...path, b.product_id], depth + 1, optional);
          continue;
        }
      }
      add(l.component_product_id, need, optional);
    }
  };
  walk(bom, Math.max(qtyPlanned, 0), [], 0, false);
  return [...raw].map(([product_id, v]) => ({ product_id, qty: Math.ceil(v.qty - 1e-9), optional: v.optional })).filter((r) => r.qty > 0);
}

export interface ShortageLine {
  product_id: string;
  required: number;
  available: number;
  short: number;
  optional: boolean;
}
export interface AvailabilityResult {
  ok: boolean;
  /** Units of the finished good that the available components can cover (floor over required components). */
  buildable_ratio: number;
  shortages: ShortageLine[];
}

/**
 * Compare requirements with what is available. `available` holds only tracked
 * products: a product missing from the map is untracked and never short.
 */
export function checkAvailability(reqs: ReadonlyArray<Requirement>, available: ReadonlyMap<string, number>): AvailabilityResult {
  const shortages: ShortageLine[] = [];
  let ratio = 1;
  for (const r of reqs) {
    if (!available.has(r.product_id)) continue;
    const have = Math.max(available.get(r.product_id) ?? 0, 0);
    if (have >= r.qty) continue;
    shortages.push({ product_id: r.product_id, required: r.qty, available: have, short: r.qty - have, optional: r.optional });
    if (!r.optional) ratio = Math.min(ratio, r.qty > 0 ? have / r.qty : 1);
  }
  return { ok: shortages.every((s) => s.optional), buildable_ratio: ratio, shortages };
}

/* ── kits ───────────────────────────────────────────────────────────────── */

export interface KitDef {
  output_qty: number;
  lines: ReadonlyArray<Pick<BomLineLite, "component_product_id" | "qty" | "optional">>;
}

/**
 * How many kits can be sold: min over required components of
 * floor(available ÷ qty per kit). Untracked components (absent from the map)
 * never limit; `null` = nothing limits the kit.
 */
export function kitAvailability(kit: KitDef, available: ReadonlyMap<string, number>): number | null {
  const per = Math.max(Number(kit.output_qty) || 1, 0.0001);
  let min: number | null = null;
  for (const l of kit.lines) {
    if (l.optional) continue;
    const q = (Number(l.qty) || 0) / per;
    if (q <= 0 || !available.has(l.component_product_id)) continue;
    const can = Math.floor(Math.max(available.get(l.component_product_id) ?? 0, 0) / q + 1e-9);
    min = min === null ? can : Math.min(min, can);
  }
  return min;
}

/**
 * Replace kit lines with their component lines (qty × per-kit quantity).
 * Non-kit lines pass through untouched (same object), so the result is
 * identical to the input when nothing is a kit. Nested kits expand up to
 * `maxDepth` levels; a kit that contains itself stops expanding.
 */
export function expandKitItems<T extends { qty: number; product_id?: string | null }>(items: ReadonlyArray<T>, kits: ReadonlyMap<string, KitDef>, maxDepth = 4): T[] {
  if (kits.size === 0) return items as T[];
  const out: T[] = [];
  const walk = (it: T, depth: number, path: string[]) => {
    const pid = it.product_id ?? null;
    const kit = pid ? kits.get(pid) : undefined;
    if (!pid || !kit || kit.lines.length === 0 || depth >= maxDepth || path.includes(pid)) {
      out.push(it);
      return;
    }
    const per = Math.max(Number(kit.output_qty) || 1, 0.0001);
    for (const l of kit.lines) {
      const qty = ((Number(it.qty) || 0) * (Number(l.qty) || 0)) / per;
      if (qty <= 0) continue;
      walk({ ...it, product_id: l.component_product_id, qty }, depth + 1, [...path, pid]);
    }
  };
  for (const it of items) walk(it, 0, []);
  return out;
}

/* ── lots ───────────────────────────────────────────────────────────────── */

export interface LotLite {
  id: string;
  qty_on_hand: number;
  expires_at: string | null;
  received_at: string;
}
export interface LotPick {
  lot_id: string;
  qty: number;
}

/**
 * Pick lots for `qty` units. FEFO: earliest expiry first (lots without an
 * expiry last), ties by receipt date. FIFO: oldest receipt first. "auto" uses
 * FEFO when any candidate lot has an expiry date.
 */
export function pickLots(lots: ReadonlyArray<LotLite>, qty: number, policy: "fefo" | "fifo" | "auto" = "auto"): { picks: LotPick[]; short: number; policy: "fefo" | "fifo" } {
  const live = lots.filter((l) => Number(l.qty_on_hand) > 0);
  const eff = policy === "auto" ? (live.some((l) => l.expires_at) ? "fefo" : "fifo") : policy;
  const t = (s: string | null) => (s ? new Date(s).getTime() : Number.POSITIVE_INFINITY);
  const ordered = [...live].sort((a, b) => {
    if (eff === "fefo") {
      const d = t(a.expires_at) - t(b.expires_at);
      if (d !== 0 && !Number.isNaN(d)) return d;
    }
    return t(a.received_at) - t(b.received_at) || a.id.localeCompare(b.id);
  });
  const picks: LotPick[] = [];
  let need = Math.max(Math.trunc(qty), 0);
  for (const l of ordered) {
    if (need <= 0) break;
    const take = Math.min(need, Number(l.qty_on_hand));
    picks.push({ lot_id: l.id, qty: take });
    need -= take;
  }
  return { picks, short: need, policy: eff };
}

/* ── completion costing ─────────────────────────────────────────────────── */

export interface AbsorbInput {
  /** Good units in this completion. */
  good: number;
  scrap: number;
  qty_planned: number;
  /** completed + scrapped before this completion. */
  done_before: number;
  /** Material + labour cost accumulated on the order so far. */
  material_minor: number;
  labour_minor: number;
  overhead_pct: number;
  /** Cost already moved into finished stock by earlier completions. */
  absorbed_minor: number;
  /** Σ issued ÷ Σ planned component quantities (0..1+). */
  issued_fraction: number;
  /** True when this completion closes the order. */
  final: boolean;
}
export interface AbsorbResult {
  overhead_minor: number;
  total_cost_minor: number;
  /** Cost moved into finished stock by this completion. */
  absorb_minor: number;
  /** absorb ÷ good (0 when nothing good was made). */
  unit_cost_minor: number;
}

/**
 * Actual cost of a (partial) completion. The final completion absorbs
 * everything still unabsorbed (materials issued + labour + overhead), so the
 * order's total actual cost always ends up in finished stock. A partial
 * completion absorbs the share of the unabsorbed cost that its units represent
 * of the units the issued materials cover: with everything issued up front
 * that is good ÷ remaining plan; with backflush (materials issued for exactly
 * this batch) it is all of it. Scrapped units carry no cost: the good units
 * of the same completion absorb it.
 */
export function absorbCompletion(i: AbsorbInput): AbsorbResult {
  const base = Math.max(i.material_minor, 0) + Math.max(i.labour_minor, 0);
  const overhead = Math.round((base * clampPct(i.overhead_pct, 1000)) / 100);
  const total = base + overhead;
  const unabsorbed = Math.max(total - Math.max(i.absorbed_minor, 0), 0);
  const good = Math.max(Math.trunc(i.good), 0);
  if (good <= 0) return { overhead_minor: overhead, total_cost_minor: total, absorb_minor: 0, unit_cost_minor: 0 };
  let absorb = unabsorbed;
  if (!i.final) {
    const batch = good + Math.max(Math.trunc(i.scrap), 0);
    const covered = Math.min(Math.max(i.issued_fraction, 0), 1) * Math.max(i.qty_planned, 0) - Math.max(i.done_before, 0);
    const share = Math.min(1, batch / Math.max(batch, covered));
    absorb = Math.round(unabsorbed * share);
  }
  return { overhead_minor: overhead, total_cost_minor: total, absorb_minor: absorb, unit_cost_minor: Math.round(absorb / good) };
}

/** Components to issue so that `doneAfter` of `qtyPlanned` units are covered (backflush on completion). */
export function backflushQty(qtyPlannedComponent: number, qtyIssued: number, doneAfter: number, qtyPlanned: number): number {
  if (qtyPlanned <= 0) return 0;
  const target = Math.ceil((qtyPlannedComponent * Math.min(doneAfter, qtyPlanned)) / qtyPlanned - 1e-9);
  return Math.max(target - qtyIssued, 0);
}

/* ── variance ───────────────────────────────────────────────────────────── */

export interface VarianceInput {
  qty_planned: number;
  qty_completed: number;
  qty_scrapped: number;
  yield_pct: number;
  components: ReadonlyArray<{ product_id: string; qty_planned: number; qty_issued: number; std_cost_minor: number; cost_minor: number }>;
  operations: ReadonlyArray<Pick<BomOperationLite, "seq" | "name" | "setup_min" | "run_min_per_unit" | "labour_rate_minor">>;
  logs: ReadonlyArray<{ seq: number; minutes: number | null; rate_minor: number }>;
}
export interface VarianceLine {
  planned: number;
  actual: number;
  variance: number;
  /** variance ÷ planned × 100 (null when nothing was planned). */
  pct: number | null;
}
export interface VarianceReport {
  material: VarianceLine & { lines: Array<{ product_id: string; qty_planned: number; qty_issued: number; planned_minor: number; actual_minor: number; variance_minor: number }> };
  labour: VarianceLine & { planned_minutes: number; actual_minutes: number; lines: Array<{ seq: number; name: string; planned_minutes: number; actual_minutes: number; planned_minor: number; actual_minor: number }> };
  yield: { planned_pct: number; actual_pct: number | null; variance_pct: number | null };
}

function vline(planned: number, actual: number): VarianceLine {
  const p = Math.round(planned);
  const a = Math.round(actual);
  return { planned: p, actual: a, variance: a - p, pct: p > 0 ? Math.round(((a - p) / p) * 1000) / 10 : null };
}

/** Planned vs actual for one production order (positive variance = over plan / unfavourable). */
export function varianceReport(i: VarianceInput): VarianceReport {
  const mlines = i.components.map((c) => {
    const planned = c.qty_planned * c.std_cost_minor;
    return { product_id: c.product_id, qty_planned: c.qty_planned, qty_issued: c.qty_issued, planned_minor: Math.round(planned), actual_minor: Math.round(c.cost_minor), variance_minor: Math.round(c.cost_minor - planned) };
  });
  const actualBySeq = new Map<number, { minutes: number; cost: number }>();
  for (const l of i.logs) {
    const m = Math.max(Number(l.minutes) || 0, 0);
    const cur = actualBySeq.get(l.seq) ?? { minutes: 0, cost: 0 };
    cur.minutes += m;
    cur.cost += (m / 60) * (Number(l.rate_minor) || 0);
    actualBySeq.set(l.seq, cur);
  }
  const seen = new Set<number>();
  const llines = i.operations.map((op) => {
    seen.add(op.seq);
    const pm = (Number(op.setup_min) || 0) + (Number(op.run_min_per_unit) || 0) * i.qty_planned;
    const a = actualBySeq.get(op.seq) ?? { minutes: 0, cost: 0 };
    return { seq: op.seq, name: op.name, planned_minutes: Math.round(pm), actual_minutes: Math.round(a.minutes), planned_minor: Math.round((pm / 60) * (Number(op.labour_rate_minor) || 0)), actual_minor: Math.round(a.cost) };
  });
  for (const [seq, a] of actualBySeq) if (!seen.has(seq)) llines.push({ seq, name: "Unplanned work", planned_minutes: 0, actual_minutes: Math.round(a.minutes), planned_minor: 0, actual_minor: Math.round(a.cost) });
  const done = i.qty_completed + i.qty_scrapped;
  const actualYield = done > 0 ? Math.round((i.qty_completed / done) * 1000) / 10 : null;
  const plannedYield = clampPct(Number(i.yield_pct) || 100) || 100;
  return {
    material: { ...vline(mlines.reduce((s, l) => s + l.planned_minor, 0), mlines.reduce((s, l) => s + l.actual_minor, 0)), lines: mlines },
    labour: {
      ...vline(llines.reduce((s, l) => s + l.planned_minor, 0), llines.reduce((s, l) => s + l.actual_minor, 0)),
      planned_minutes: llines.reduce((s, l) => s + l.planned_minutes, 0),
      actual_minutes: llines.reduce((s, l) => s + l.actual_minutes, 0),
      lines: llines.sort((a, b) => a.seq - b.seq),
    },
    yield: { planned_pct: plannedYield, actual_pct: actualYield, variance_pct: actualYield === null ? null : Math.round((actualYield - plannedYield) * 10) / 10 },
  };
}

/* ── MRP-lite planner ───────────────────────────────────────────────────── */

export interface PlannerProduct {
  id: string;
  name: string;
  on_hand: number;
  /** Reserved for something other than the dated demand passed in. */
  reserved_other: number;
  reorder_point: number;
  track_stock: boolean;
  /** Days to make (has BOM) or to buy. */
  lead_days?: number;
  preferred_supplier_id?: string | null;
  unit_cost_minor?: number;
}
export interface PlannerDemand {
  product_id: string;
  qty: number;
  /** ISO date the goods are needed; null = as soon as possible. */
  due_at: string | null;
  ref?: string | null;
}
export interface PlannerSupply {
  product_id: string;
  qty: number;
}
export interface PlannedProduction {
  product_id: string;
  bom_id: string;
  qty: number;
  start_at: string;
  due_at: string;
  reason: string;
  level: number;
}
export interface PlannedPurchase {
  product_id: string;
  qty: number;
  order_by: string;
  need_by: string;
  supplier_id: string | null;
  unit_cost_minor: number;
  reason: string;
}
export interface MrpPlan {
  production: PlannedProduction[];
  purchases: PlannedPurchase[];
  warnings: string[];
}
export interface MrpInput {
  products: ReadonlyMap<string, PlannerProduct>;
  bomsByProduct: ReadonlyMap<string, BomLite>;
  demand: ReadonlyArray<PlannerDemand>;
  /** Open production orders (remaining good qty) and open purchase orders (not yet received). */
  scheduledProduction?: ReadonlyArray<PlannerSupply>;
  scheduledPurchases?: ReadonlyArray<PlannerSupply>;
  now: string;
  defaultMakeDays?: number;
  defaultBuyDays?: number;
  maxDepth?: number;
}

const DAY = 86_400_000;

/**
 * MRP-lite. Level by level: net each product's position
 * (on hand − other reservations + scheduled supply − dated demand − reorder point);
 * a shortfall on a product with a (non-phantom) BOM becomes a suggested
 * production order (rounded up to whole batches) whose component requirements
 * become dependent demand dated at the order's start; a shortfall on a bought
 * product becomes a purchase suggestion to be ordered lead-time days earlier.
 * Phantom BOMs are exploded straight through. Untracked products are ignored.
 */
export function planMrp(i: MrpInput): MrpPlan {
  const now = new Date(i.now).getTime();
  const makeDays = i.defaultMakeDays ?? 2;
  const buyDays = i.defaultBuyDays ?? 7;
  const maxDepth = Math.min(Math.max(i.maxDepth ?? MAX_BOM_DEPTH, 1), 20);
  const warnings: string[] = [];
  const production: PlannedProduction[] = [];
  const purchases = new Map<string, PlannedPurchase>();

  const supply = new Map<string, number>();
  for (const s of [...(i.scheduledProduction ?? []), ...(i.scheduledPurchases ?? [])]) supply.set(s.product_id, (supply.get(s.product_id) ?? 0) + Math.max(s.qty, 0));
  /** What is left of on-hand + scheduled supply per product as demand is netted off. */
  const position = new Map<string, number>();
  const pos = (pid: string): number => {
    if (!position.has(pid)) {
      const p = i.products.get(pid);
      position.set(pid, p ? p.on_hand - Math.max(p.reserved_other, 0) + (supply.get(pid) ?? 0) : 0);
    }
    return position.get(pid) ?? 0;
  };

  interface Level {
    product_id: string;
    qty: number;
    due: number;
    reason: string;
  }
  let level: Level[] = [];
  const direct = new Map<string, { qty: number; due: number; refs: string[] }>();
  for (const d of i.demand) {
    if (d.qty <= 0) continue;
    const due = d.due_at ? new Date(d.due_at).getTime() : now;
    const cur = direct.get(d.product_id) ?? { qty: 0, due: Number.isNaN(due) ? now : due, refs: [] };
    cur.qty += d.qty;
    cur.due = Math.min(cur.due, Number.isNaN(due) ? now : due);
    if (d.ref && cur.refs.length < 3) cur.refs.push(d.ref);
    direct.set(d.product_id, cur);
  }
  // Safety stock: every tracked product must end at or above its reorder point.
  const ids = new Set<string>([...direct.keys()]);
  for (const [id, p] of i.products) if (p.track_stock && p.reorder_point > 0) ids.add(id);
  for (const id of ids) {
    const p = i.products.get(id);
    const d = direct.get(id);
    const need = (d?.qty ?? 0) + (p && p.track_stock ? Math.max(p.reorder_point, 0) : 0);
    if (need <= 0) continue;
    const reason = d ? `Open orders${d.refs.length ? ` (${d.refs.join(", ")})` : ""}${p && p.reorder_point > 0 ? " + reorder point" : ""}` : "Below reorder point";
    level.push({ product_id: id, qty: need, due: d?.due ?? now, reason });
  }

  for (let depth = 0; depth < maxDepth && level.length > 0; depth++) {
    const next = new Map<string, Level>();
    for (const l of level) {
      const p = i.products.get(l.product_id);
      if (!p) {
        warnings.push(`Unknown product ${l.product_id} skipped`);
        continue;
      }
      const bom = i.bomsByProduct.get(p.id);
      const phantom = bom?.kind === "phantom";
      let short = l.qty;
      if (!phantom) {
        if (!p.track_stock) continue;
        const have = pos(p.id);
        const used = Math.min(Math.max(have, 0), l.qty);
        position.set(p.id, have - l.qty);
        short = l.qty - used;
        if (have < 0) short = l.qty;
      }
      if (short <= 0) continue;
      if (bom && bom.lines.length > 0) {
        let qty = short;
        if (!phantom) {
          const batch = Math.max(Math.round(goodUnits(bom)), 1);
          qty = Math.ceil(short / batch) * batch;
          position.set(p.id, (position.get(p.id) ?? 0) + qty);
        }
        const lead = (p.lead_days ?? makeDays) * DAY;
        const due = Math.max(l.due, now + (phantom ? 0 : lead));
        const start = phantom ? due : Math.max(due - lead, now);
        if (!phantom) production.push({ product_id: p.id, bom_id: bom.id, qty, start_at: new Date(start).toISOString(), due_at: new Date(due).toISOString(), reason: l.reason, level: depth });
        for (const r of componentRequirements({ ...bom, kind: "standard" }, qty)) {
          const cur = next.get(r.product_id);
          const why = `Needed for ${p.name}`;
          if (cur) {
            cur.qty += r.qty;
            cur.due = Math.min(cur.due, start);
          } else next.set(r.product_id, { product_id: r.product_id, qty: r.qty, due: start, reason: why });
        }
      } else {
        const lead = (p.lead_days ?? buyDays) * DAY;
        const need = Math.max(l.due, now);
        const prev = purchases.get(p.id);
        position.set(p.id, (position.get(p.id) ?? 0) + short);
        if (prev) {
          prev.qty += short;
          if (new Date(prev.need_by).getTime() > need) {
            prev.need_by = new Date(need).toISOString();
            prev.order_by = new Date(Math.max(need - lead, now)).toISOString();
          }
        } else {
          purchases.set(p.id, { product_id: p.id, qty: short, need_by: new Date(need).toISOString(), order_by: new Date(Math.max(need - lead, now)).toISOString(), supplier_id: p.preferred_supplier_id ?? null, unit_cost_minor: p.unit_cost_minor ?? 0, reason: l.reason });
        }
      }
    }
    level = [...next.values()];
    if (depth === maxDepth - 1 && level.length > 0) warnings.push(`Depth cap (${maxDepth}) reached; deeper components were not planned`);
  }
  production.sort((a, b) => a.start_at.localeCompare(b.start_at) || b.level - a.level);
  return { production, purchases: [...purchases.values()].sort((a, b) => a.order_by.localeCompare(b.order_by)), warnings };
}

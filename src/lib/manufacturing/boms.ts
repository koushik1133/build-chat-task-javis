import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { insertInBatches } from "@/lib/db/batch";
import { likeContains } from "@/lib/like";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { MfgError } from "./errors";
import { getManufacturingSettings } from "./settings";
import { assertNoCycle, BOM_KINDS, BOM_STATUSES, rollUpCost, type BomKind, type BomLite, type BomStatus, type CostRollup } from "./pure";
import { partialOf } from "@/lib/validation/partial";

/**
 * Bills of materials: versioned recipes for a finished good (components per
 * output batch + routing operations). One BOM per product is `active`;
 * production orders freeze a snapshot, so editing a BOM never changes orders
 * already created.
 */

export const BomLineInputSchema = z
  .object({
    component_product_id: z.string().min(1).max(100),
    qty: z.number().positive().max(1_000_000),
    unit: z.string().trim().max(32).nullable().optional(),
    scrap_pct: z.number().min(0).max(100).default(0),
    optional: z.boolean().default(false),
  })
  .strict();
export const BomOperationInputSchema = z
  .object({
    seq: z.number().int().min(1).max(10_000),
    name: z.string().trim().min(1).max(200),
    work_center: z.string().trim().max(120).nullable().optional(),
    setup_min: z.number().int().min(0).max(100_000).default(0),
    run_min_per_unit: z.number().min(0).max(100_000).default(0),
    /** Hourly labour rate, minor units. */
    labour_rate_minor: z.number().int().min(0).max(1_000_000_000).default(0),
    instructions: z.string().trim().max(4000).nullable().optional(),
  })
  .strict();
export const BomInputSchema = z
  .object({
    product_id: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(200).optional(),
    kind: z.enum(BOM_KINDS).default("standard"),
    output_qty: z.number().int().min(1).max(1_000_000).default(1),
    yield_pct: z.number().gt(0).max(100).default(100),
    notes: z.string().trim().max(4000).nullable().optional(),
    lines: z.array(BomLineInputSchema).max(300).default([]),
    operations: z.array(BomOperationInputSchema).max(100).default([]),
  })
  .strict();
export type BomInput = z.infer<typeof BomInputSchema>;
export const BomPatchSchema = partialOf(BomInputSchema.omit({ product_id: true })).strict();
export type BomPatch = z.infer<typeof BomPatchSchema>;

interface BomRow {
  id: string;
  user_id: string;
  product_id: string;
  version: number;
  name: string;
  status: BomStatus;
  kind: BomKind;
  output_qty: number;
  yield_pct: string | number;
  notes: string | null;
  created_at: string;
  updated_at: string;
  product_name?: string | null;
  product_sku?: string | null;
  product_is_kit?: boolean | null;
  line_count?: string | number | null;
}
interface LineRow {
  id: string;
  bom_id: string;
  component_product_id: string;
  qty: string | number;
  unit: string | null;
  scrap_pct: string | number;
  optional: boolean;
  sort: number;
  component_name?: string | null;
  component_sku?: string | null;
  component_cost_minor?: string | number | null;
  component_unit?: string | null;
}
interface OpRow {
  id: string;
  bom_id: string;
  seq: number;
  name: string;
  work_center: string | null;
  setup_min: number;
  run_min_per_unit: string | number;
  labour_rate_minor: string | number;
  instructions: string | null;
}

export interface BomLineDTO {
  id: string;
  component_product_id: string;
  component_name: string | null;
  component_sku: string | null;
  component_cost_minor: number;
  qty: number;
  unit: string | null;
  scrap_pct: number;
  optional: boolean;
}
export interface BomOperationDTO {
  id: string;
  seq: number;
  name: string;
  work_center: string | null;
  setup_min: number;
  run_min_per_unit: number;
  labour_rate_minor: number;
  instructions: string | null;
}
export interface BomDTO {
  id: string;
  product_id: string;
  product_name: string | null;
  product_sku: string | null;
  product_is_kit: boolean;
  version: number;
  name: string;
  status: BomStatus;
  kind: BomKind;
  output_qty: number;
  yield_pct: number;
  notes: string | null;
  line_count: number;
  lines: BomLineDTO[];
  operations: BomOperationDTO[];
  created_at: string;
  updated_at: string;
}

const iso = (v: string | Date): string => new Date(v).toISOString();

function toLine(r: LineRow): BomLineDTO {
  return {
    id: r.id,
    component_product_id: r.component_product_id,
    component_name: r.component_name ?? null,
    component_sku: r.component_sku ?? null,
    component_cost_minor: Number(r.component_cost_minor ?? 0),
    qty: Number(r.qty),
    unit: r.unit ?? r.component_unit ?? null,
    scrap_pct: Number(r.scrap_pct),
    optional: Boolean(r.optional),
  };
}
function toOp(r: OpRow): BomOperationDTO {
  return { id: r.id, seq: Number(r.seq), name: r.name, work_center: r.work_center, setup_min: Number(r.setup_min), run_min_per_unit: Number(r.run_min_per_unit), labour_rate_minor: Number(r.labour_rate_minor), instructions: r.instructions };
}
function toBom(r: BomRow, lines: BomLineDTO[] = [], operations: BomOperationDTO[] = []): BomDTO {
  return {
    id: r.id,
    product_id: r.product_id,
    product_name: r.product_name ?? null,
    product_sku: r.product_sku ?? null,
    product_is_kit: r.product_is_kit === true,
    version: Number(r.version),
    name: r.name,
    status: (BOM_STATUSES as readonly string[]).includes(r.status) ? r.status : "draft",
    kind: r.kind === "phantom" ? "phantom" : "standard",
    output_qty: Number(r.output_qty),
    yield_pct: Number(r.yield_pct),
    notes: r.notes,
    line_count: r.line_count === undefined || r.line_count === null ? lines.length : Number(r.line_count),
    lines,
    operations,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export function bomToLite(b: Pick<BomDTO, "id" | "product_id" | "kind" | "output_qty" | "yield_pct" | "lines" | "operations">): BomLite {
  return {
    id: b.id,
    product_id: b.product_id,
    kind: b.kind,
    output_qty: b.output_qty,
    yield_pct: b.yield_pct,
    lines: b.lines.map((l) => ({ component_product_id: l.component_product_id, qty: l.qty, scrap_pct: l.scrap_pct, optional: l.optional, unit: l.unit })),
    operations: b.operations.map((o) => ({ seq: o.seq, name: o.name, work_center: o.work_center, setup_min: o.setup_min, run_min_per_unit: o.run_min_per_unit, labour_rate_minor: o.labour_rate_minor, instructions: o.instructions })),
  };
}

const BOM_SELECT = `SELECT b.*, p.name AS product_name, p.sku AS product_sku, p.is_kit AS product_is_kit,
    (SELECT COUNT(*) FROM bom_lines l WHERE l.user_id = b.user_id AND l.bom_id = b.id) AS line_count
  FROM boms b LEFT JOIN products p ON p.id = b.product_id AND p.user_id = b.user_id`;

export interface ListBomsOpts {
  productId?: string | null;
  status?: string | null;
  q?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listBoms(dataId: string, opts: ListBomsOpts = {}): Promise<BomDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${BOM_SELECT} WHERE b.user_id = $1`;
  if (opts.productId) {
    params.push(opts.productId);
    sql += ` AND b.product_id = $${params.length}`;
  }
  if (opts.status && (BOM_STATUSES as readonly string[]).includes(opts.status)) {
    params.push(opts.status);
    sql += ` AND b.status = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim()));
    sql += ` AND (b.name ILIKE $${params.length} OR p.name ILIKE $${params.length} OR COALESCE(p.sku, '') ILIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "b." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY ${keysetOrder("b.")} LIMIT $${params.length}`;
  return (await query<BomRow>(sql, params)).map((r) => toBom(r));
}

async function loadParts(dataId: string, bomIds: string[]): Promise<{ lines: Map<string, BomLineDTO[]>; ops: Map<string, BomOperationDTO[]> }> {
  const lines = new Map<string, BomLineDTO[]>();
  const ops = new Map<string, BomOperationDTO[]>();
  if (bomIds.length === 0) return { lines, ops };
  const lrows = await query<LineRow>(
    `SELECT l.*, p.name AS component_name, p.sku AS component_sku, p.cost_minor AS component_cost_minor, p.unit AS component_unit
       FROM bom_lines l LEFT JOIN products p ON p.id = l.component_product_id AND p.user_id = l.user_id
      WHERE l.user_id = $1 AND l.bom_id = ANY($2::text[]) ORDER BY l.sort ASC, l.created_at ASC`,
    [dataId, bomIds]
  );
  for (const r of lrows) lines.set(r.bom_id, [...(lines.get(r.bom_id) ?? []), toLine(r)]);
  const orows = await query<OpRow>(`SELECT * FROM bom_operations WHERE user_id = $1 AND bom_id = ANY($2::text[]) ORDER BY seq ASC, created_at ASC`, [dataId, bomIds]);
  for (const r of orows) ops.set(r.bom_id, [...(ops.get(r.bom_id) ?? []), toOp(r)]);
  return { lines, ops };
}

export async function getBom(dataId: string, id: string): Promise<BomDTO | null> {
  const row = await queryOne<BomRow>(`${BOM_SELECT} WHERE b.user_id = $1 AND b.id = $2`, [dataId, id]);
  if (!row) return null;
  const parts = await loadParts(dataId, [row.id]);
  return toBom(row, parts.lines.get(row.id) ?? [], parts.ops.get(row.id) ?? []);
}

export async function getActiveBom(dataId: string, productId: string): Promise<BomDTO | null> {
  const row = await queryOne<BomRow>(`${BOM_SELECT} WHERE b.user_id = $1 AND b.product_id = $2 AND b.status = 'active' ORDER BY b.version DESC LIMIT 1`, [dataId, productId]);
  if (!row) return null;
  const parts = await loadParts(dataId, [row.id]);
  return toBom(row, parts.lines.get(row.id) ?? [], parts.ops.get(row.id) ?? []);
}

/** Every active BOM of the org keyed by finished product (bounded), for explosion / planning. */
export async function loadActiveBomGraph(dataId: string): Promise<Map<string, BomLite>> {
  const rows = await query<BomRow>(`SELECT b.* FROM boms b WHERE b.user_id = $1 AND b.status = 'active' ORDER BY b.version DESC LIMIT 2000`, [dataId]);
  const parts = await loadParts(dataId, rows.map((r) => r.id));
  const out = new Map<string, BomLite>();
  for (const r of rows) {
    if (out.has(r.product_id)) continue;
    out.set(r.product_id, bomToLite(toBom(r, parts.lines.get(r.id) ?? [], parts.ops.get(r.id) ?? [])));
  }
  return out;
}

async function assertProducts(dataId: string, productId: string, lines: ReadonlyArray<{ component_product_id: string }>): Promise<{ name: string }> {
  const ids = [...new Set([productId, ...lines.map((l) => l.component_product_id)])];
  const rows = await query<{ id: string; name: string; options: string | null }>(`SELECT id, name, options FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`, [dataId, ids]);
  const group = rows.find((r) => r.options);
  if (group) throw new MfgError("invalid", `"${group.name}" comes in options. Choose which one first.`);
  const found = new Map(rows.map((r) => [r.id, r.name]));
  const product = found.get(productId);
  if (!product) throw new MfgError("not_found", "Product not found");
  for (const l of lines) {
    if (l.component_product_id === productId) throw new MfgError("bom_cycle", "A product cannot be a component of its own bill of materials", { path: [productId, productId] });
    if (!found.has(l.component_product_id)) throw new MfgError("invalid", `Component ${l.component_product_id} is not a product in this workspace`);
  }
  const seen = new Set<string>();
  for (const l of lines) {
    if (seen.has(l.component_product_id)) throw new MfgError("invalid", "Each component may appear only once; combine duplicate lines");
    seen.add(l.component_product_id);
  }
  return { name: product };
}

/** Cycle check against the org's active BOMs with this BOM standing in for its product. */
async function assertAcyclic(dataId: string, bom: BomLite): Promise<void> {
  const graph = await loadActiveBomGraph(dataId);
  graph.set(bom.product_id, bom);
  assertNoCycle(bom.product_id, graph);
}

async function writeParts(dataId: string, bomId: string, lines: BomInput["lines"] | undefined, operations: BomInput["operations"] | undefined): Promise<void> {
  if (lines) {
    await query(`DELETE FROM bom_lines WHERE user_id = $1 AND bom_id = $2`, [dataId, bomId]);
    await insertInBatches(
      "bom_lines",
      ["id", "user_id", "bom_id", "component_product_id", "qty", "unit", "scrap_pct", "optional", "sort"],
      lines.map((l, i) => [randomUUID(), dataId, bomId, l.component_product_id, l.qty, l.unit ?? null, l.scrap_pct ?? 0, l.optional ?? false, i])
    );
  }
  if (operations) {
    await query(`DELETE FROM bom_operations WHERE user_id = $1 AND bom_id = $2`, [dataId, bomId]);
    await insertInBatches(
      "bom_operations",
      ["id", "user_id", "bom_id", "seq", "name", "work_center", "setup_min", "run_min_per_unit", "labour_rate_minor", "instructions"],
      operations.map((o) => [randomUUID(), dataId, bomId, o.seq, o.name, o.work_center ?? null, o.setup_min ?? 0, o.run_min_per_unit ?? 0, o.labour_rate_minor ?? 0, o.instructions ?? null])
    );
  }
}

export async function createBom(dataId: string, input: BomInput, actorId?: string | null): Promise<BomDTO> {
  const product = await assertProducts(dataId, input.product_id, input.lines);
  const id = randomUUID();
  await assertAcyclic(dataId, { id, product_id: input.product_id, kind: input.kind, output_qty: input.output_qty, yield_pct: input.yield_pct, lines: input.lines.map((l) => ({ ...l, scrap_pct: l.scrap_pct ?? 0 })), operations: [] });
  const v = await queryOne<{ v: number | string | null }>(`SELECT MAX(version) AS v FROM boms WHERE user_id = $1 AND product_id = $2`, [dataId, input.product_id]);
  const version = Number(v?.v ?? 0) + 1;
  await query(
    `INSERT INTO boms (id, user_id, product_id, version, name, status, kind, output_qty, yield_pct, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7, $8, $9, $10)`,
    [id, dataId, input.product_id, version, input.name ?? `${product.name} v${version}`, input.kind, input.output_qty, input.yield_pct, input.notes ?? null, actorId ?? null]
  );
  await writeParts(dataId, id, input.lines, input.operations);
  const out = await getBom(dataId, id);
  if (!out) throw new Error("BOM vanished after insert");
  return out;
}

export async function updateBom(dataId: string, id: string, patch: BomPatch): Promise<BomDTO> {
  const cur = await getBom(dataId, id);
  if (!cur) throw new MfgError("not_found", "Bill of materials not found");
  if (cur.status === "archived") throw new MfgError("bad_state", "Archived bills of materials are read-only; create a new version instead");
  const lines = patch.lines ?? cur.lines.map((l) => ({ component_product_id: l.component_product_id, qty: l.qty, unit: l.unit, scrap_pct: l.scrap_pct, optional: l.optional }));
  if (patch.lines) await assertProducts(dataId, cur.product_id, patch.lines);
  if (patch.lines || patch.kind) {
    await assertAcyclic(dataId, { id, product_id: cur.product_id, kind: patch.kind ?? cur.kind, output_qty: patch.output_qty ?? cur.output_qty, yield_pct: patch.yield_pct ?? cur.yield_pct, lines: lines.map((l) => ({ ...l, scrap_pct: l.scrap_pct ?? 0 })), operations: [] });
  }
  await query(
    `UPDATE boms SET name = $3, kind = $4, output_qty = $5, yield_pct = $6, notes = $7, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
    [id, dataId, patch.name ?? cur.name, patch.kind ?? cur.kind, patch.output_qty ?? cur.output_qty, patch.yield_pct ?? cur.yield_pct, patch.notes === undefined ? cur.notes : patch.notes]
  );
  await writeParts(dataId, id, patch.lines, patch.operations);
  const out = await getBom(dataId, id);
  if (!out) throw new Error("BOM vanished after update");
  return out;
}

/**
 * Make this BOM the product's active one. Any other active BOM for the same
 * product is archived (before and after the switch, so two concurrent
 * activations cannot leave two active BOMs).
 */
export async function activateBom(dataId: string, id: string): Promise<BomDTO> {
  const cur = await getBom(dataId, id);
  if (!cur) throw new MfgError("not_found", "Bill of materials not found");
  if (cur.lines.length === 0) throw new MfgError("invalid", "Add at least one component before activating");
  await assertAcyclic(dataId, bomToLite(cur));
  await withRetry(async () => {
    const archive = `UPDATE boms SET status = 'archived', updated_at = NOW() WHERE user_id = $1 AND product_id = $2 AND status = 'active' AND id <> $3`;
    await query(archive, [dataId, cur.product_id, id]);
    await query(`UPDATE boms SET status = 'active', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
    await query(archive, [dataId, cur.product_id, id]);
  });
  const out = await getBom(dataId, id);
  if (!out) throw new Error("BOM vanished after activation");
  return out;
}

export async function archiveBom(dataId: string, id: string): Promise<BomDTO> {
  const rows = await query<{ id: string }>(`UPDATE boms SET status = 'archived', updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id`, [id, dataId]);
  if (rows.length === 0) throw new MfgError("not_found", "Bill of materials not found");
  const out = await getBom(dataId, id);
  if (!out) throw new Error("BOM vanished after archive");
  return out;
}

/** Copy a BOM into a new draft version (the way to change an archived or in-use recipe). */
export async function newBomVersion(dataId: string, id: string, actorId?: string | null): Promise<BomDTO> {
  const cur = await getBom(dataId, id);
  if (!cur) throw new MfgError("not_found", "Bill of materials not found");
  return createBom(
    dataId,
    {
      product_id: cur.product_id,
      kind: cur.kind,
      output_qty: cur.output_qty,
      yield_pct: cur.yield_pct,
      notes: cur.notes,
      lines: cur.lines.map((l) => ({ component_product_id: l.component_product_id, qty: l.qty, unit: l.unit, scrap_pct: l.scrap_pct, optional: l.optional })),
      operations: cur.operations.map((o) => ({ seq: o.seq, name: o.name, work_center: o.work_center, setup_min: o.setup_min, run_min_per_unit: o.run_min_per_unit, labour_rate_minor: o.labour_rate_minor, instructions: o.instructions })),
    },
    actorId
  );
}

export interface BomCostView {
  rollup: CostRollup;
  overhead_pct: number;
  currency: string;
  /** Names/costs for every product that appears in the cost tree. */
  products: Record<string, { name: string; sku: string | null; unit: string; cost_minor: number }>;
}

/** Multi-level cost roll-up for one BOM (sub-assemblies use their active BOM; this BOM stands in for its own product). */
export async function bomCostRollup(dataId: string, bom: BomDTO): Promise<BomCostView> {
  const graph = await loadActiveBomGraph(dataId);
  graph.set(bom.product_id, bomToLite(bom));
  const ids = new Set<string>([bom.product_id]);
  for (const b of graph.values()) for (const l of b.lines) ids.add(l.component_product_id);
  const rows = await query<{ id: string; name: string; sku: string | null; unit: string; cost_minor: string | number; currency: string }>(
    `SELECT id, name, sku, unit, cost_minor, currency FROM products WHERE user_id = $1 AND id = ANY($2::text[])`,
    [dataId, [...ids]]
  );
  const costs = new Map(rows.map((r) => [r.id, Number(r.cost_minor)]));
  const settings = await getManufacturingSettings(dataId);
  const rollup = rollUpCost(bom.product_id, graph, costs, { overheadPct: settings.overhead_pct });
  const products: BomCostView["products"] = {};
  const collect = (nodes: CostRollup["tree"]) => {
    for (const n of nodes) {
      const r = rows.find((x) => x.id === n.product_id);
      if (r) products[r.id] = { name: r.name, sku: r.sku, unit: r.unit, cost_minor: Number(r.cost_minor) };
      collect(n.children);
    }
  };
  collect(rollup.tree);
  return { rollup, overhead_pct: settings.overhead_pct, currency: rows.find((r) => r.id === bom.product_id)?.currency ?? "USD", products };
}

/* ── product flags (kit / tracking) ─────────────────────────────────────── */

export const ProductFlagsSchema = z.object({ is_kit: z.boolean().optional(), tracking: z.enum(["none", "lot", "serial"]).optional() }).strict();
export type ProductFlags = z.infer<typeof ProductFlagsSchema>;

export async function getProductFlags(dataId: string, productId: string): Promise<{ id: string; is_kit: boolean; tracking: "none" | "lot" | "serial" } | null> {
  const r = await queryOne<{ id: string; is_kit: boolean | null; tracking: string | null }>(`SELECT id, is_kit, tracking FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [productId, dataId]);
  return r ? { id: r.id, is_kit: r.is_kit === true, tracking: r.tracking === "lot" || r.tracking === "serial" ? r.tracking : "none" } : null;
}

export async function setProductFlags(dataId: string, productId: string, flags: ProductFlags): Promise<{ id: string; is_kit: boolean; tracking: "none" | "lot" | "serial" }> {
  const cur = await getProductFlags(dataId, productId);
  if (!cur) throw new MfgError("not_found", "Product not found");
  if (await queryOne<{ id: string }>(`SELECT id FROM products WHERE id = $1 AND user_id = $2 AND options IS NOT NULL`, [productId, dataId])) throw new MfgError("invalid", "This product comes in options. Choose which one first.");
  const next = { is_kit: flags.is_kit ?? cur.is_kit, tracking: flags.tracking ?? cur.tracking };
  if (next.is_kit && next.tracking !== "none") throw new MfgError("invalid", "A kit has no stock of its own, so it cannot be lot or serial tracked; track its components instead");
  await query(`UPDATE products SET is_kit = $3, tracking = $4, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [productId, dataId, next.is_kit, next.tracking === "none" ? null : next.tracking]);
  return { id: productId, ...next };
}

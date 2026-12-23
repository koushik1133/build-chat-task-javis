import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { tableExists } from "@/lib/table-exists";
import { OPENING_STOCK_NOTE } from "@/lib/ledger/rules";
import {
  cleanOptions,
  comboKey,
  combinations,
  MAX_OPTION_NAME,
  MAX_OPTION_VALUE,
  MAX_OPTION_VALUES,
  MAX_OPTIONS,
  MAX_VARIANTS,
  optionsProblem,
  parseOptions,
  parseOptionValues,
  variantName,
  type OptionValues,
  type ProductOption,
} from "./options.shared";

/**
 * Product options. A product with options (the "parent") is never sold or stocked itself; each combination is a
 * row in `products` of its own with `parent_id` set, so stock, the till, invoices, orders, purchasing, counts and
 * the books handle it like any other product.
 */

const money = z.number().int().min(0).max(1_000_000_000_000);
const qty = z.number().int().min(0).max(100_000_000);

export const VariantInputSchema = z
  .object({
    /** An existing combination, so that renaming a choice keeps its stock and history. */
    id: z.string().max(100).optional(),
    values: z.record(z.string().max(MAX_OPTION_NAME), z.string().max(MAX_OPTION_VALUE)),
    sku: z.string().trim().max(64).nullable().optional(),
    barcode: z.string().trim().max(100).nullable().optional(),
    unit_price_minor: money.optional(),
    cost_minor: money.optional(),
    /** Opening stock; only used for a combination that does not exist yet. */
    stock_on_hand: qty.optional(),
    reorder_point: qty.optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type VariantInput = z.infer<typeof VariantInputSchema>;

export const OptionsSchema = z
  .array(z.object({ name: z.string().max(MAX_OPTION_NAME), values: z.array(z.string().max(MAX_OPTION_VALUE)).max(MAX_OPTION_VALUES) }).strict())
  .max(MAX_OPTIONS);
export const VariantsSchema = z.array(VariantInputSchema).max(MAX_VARIANTS);

export interface OptionSetup {
  /** Empty: turn the product back into one without options. */
  options: ProductOption[];
  /** The combinations to sell. Omitted: every combination, at the product's own price and cost. */
  variants?: VariantInput[];
  /** Whether the combinations count stock. Omitted: left as it is. */
  track_stock?: boolean;
}

/** Something the person can fix; the message is shown to them as written. */
export class OptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OptionsError";
  }
}

interface BaseRow {
  id: string;
  parent_id: string | null;
  options: string | null;
  option_values: string | null;
  sku: string | null;
  barcode: string | null;
  name: string;
  description: string | null;
  kind: string;
  unit: string;
  unit_price_minor: string | number;
  cost_minor: string | number;
  currency: string;
  tax_rate_bp: number;
  track_stock: boolean;
  stock_on_hand: number;
  stock_reserved: number;
  reorder_point: number;
  preferred_supplier_id: string | null;
  pos_quick_key: boolean | null;
  pos_category: string | null;
  is_gift_card: boolean | null;
  is_kit: boolean | null;
  tracking: string | null;
  hsn_sac_code: string | null;
  tax_category: string | null;
  weight_grams: number | null;
  hs_code: string | null;
  active: boolean;
}

const COLS =
  "id, parent_id, options, option_values, sku, barcode, name, description, kind, unit, unit_price_minor, cost_minor, currency, tax_rate_bp, track_stock, stock_on_hand, stock_reserved, reorder_point, preferred_supplier_id, pos_quick_key, pos_category, is_gift_card, is_kit, tracking, hsn_sac_code, tax_category, weight_grams, hs_code, active";

async function loadParent(dataId: string, id: string): Promise<BaseRow> {
  const row = await queryOne<BaseRow>(`SELECT ${COLS} FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, dataId]);
  if (!row) throw new OptionsError("Product not found");
  return row;
}

async function loadVariantRows(dataId: string, parentId: string): Promise<BaseRow[]> {
  return query<BaseRow>(`SELECT ${COLS} FROM products WHERE user_id = $1 AND parent_id = $2 AND deleted_at IS NULL ORDER BY created_at ASC, id ASC`, [dataId, parentId]);
}

interface Planned {
  id: string;
  existing: BaseRow | null;
  values: OptionValues;
  name: string;
  sku: string | null;
  barcode: string | null;
  price: number;
  cost: number;
  opening: number;
  reorder: number;
  active: boolean;
  track: boolean;
}

export interface OptionPlan {
  parent: BaseRow;
  options: ProductOption[];
  rows: Planned[];
  removed: BaseRow[];
}

const blank = (s: string | null | undefined): string | null => s?.trim() || null;

/** Turning a product that is already in use into a group: whatever still points at it must be finished first. */
async function assertCanBecomeGroup(dataId: string, p: BaseRow): Promise<void> {
  if (p.parent_id) throw new OptionsError("This is already one choice of a product. Change the options on the main product.");
  if (p.is_gift_card) throw new OptionsError("A gift card cannot have options.");
  if (p.is_kit || p.tracking) throw new OptionsError("A kit or a batch-tracked product cannot have options.");
  if (Number(p.stock_reserved) !== 0) throw new OptionsError(`Some of "${p.name}" is set aside for an order, a quote or a job. Finish or cancel that first, then add options.`);
  if (Number(p.stock_on_hand) !== 0) throw new OptionsError(`"${p.name}" has ${p.stock_on_hand} in stock. Set its stock to zero first, then add the stock for each choice.`);
  if ((await tableExists("boms")) && (await tableExists("bom_lines"))) {
    const used = await queryOne<{ n: number }>(
      `SELECT ((SELECT COUNT(*) FROM boms WHERE user_id = $1 AND product_id = $2 AND status <> 'archived')
             + (SELECT COUNT(*) FROM bom_lines l JOIN boms b ON b.id = l.bom_id WHERE l.user_id = $1 AND l.component_product_id = $2 AND b.status <> 'archived'))::int AS n`,
      [dataId, p.id]
    );
    if (Number(used?.n ?? 0) > 0) throw new OptionsError(`"${p.name}" is used in a recipe. Remove it from the recipe first.`);
  }
  if (await tableExists("purchase_orders")) {
    const open = await queryOne<{ number: string }>(
      `SELECT number FROM purchase_orders WHERE user_id = $1 AND status IN ('draft', 'sent', 'partially_received') AND items LIKE $2 LIMIT 1`,
      [dataId, `%"${p.id}"%`]
    );
    if (open) throw new OptionsError(`"${p.name}" is on purchase order ${open.number}, which has not arrived. Receive or cancel it first.`);
  }
}

/**
 * Work out what saving these options would do, and refuse anything that cannot be done, before anything is written.
 * `parentOverrides` are the values about to be saved on the product itself (a new name, price or cost).
 */
export async function planProductOptions(
  dataId: string,
  parentId: string,
  setup: OptionSetup,
  parentOverrides: { name?: string; unit_price_minor?: number; cost_minor?: number } = {}
): Promise<OptionPlan> {
  const problem = optionsProblem(setup.options);
  if (problem) throw new OptionsError(problem);
  const options = cleanOptions(setup.options);
  const loaded = await loadParent(dataId, parentId);
  const parent: BaseRow = { ...loaded, name: parentOverrides.name?.trim() || loaded.name };
  const current = await loadVariantRows(dataId, parentId);
  const wasGroup = Boolean(parseOptions(parent.options));
  if (options.length > 0 && !wasGroup) await assertCanBecomeGroup(dataId, loaded);

  const oldOptions = parseOptions(parent.options) ?? [];
  const price = parentOverrides.unit_price_minor ?? Number(parent.unit_price_minor);
  const cost = parentOverrides.cost_minor ?? Number(parent.cost_minor);
  const trackDefault = setup.track_stock ?? (current.length > 0 ? current.some((v) => v.track_stock) : Boolean(parent.track_stock));

  const wanted: VariantInput[] = options.length === 0 ? [] : (setup.variants ?? combinations(options).map((values) => ({ values })));
  if (options.length > 0 && wanted.length === 0) throw new OptionsError("Keep at least one combination to sell.");
  if (wanted.length > MAX_VARIANTS) throw new OptionsError(`A product can have at most ${MAX_VARIANTS} combinations. Remove some choices.`);

  // Each submitted value is matched to the option's own spelling.
  const canonical = (values: OptionValues): OptionValues => {
    const given = new Map(Object.entries(values).map(([k, v]) => [k.trim().toLowerCase(), v.trim().replace(/\s+/g, " ").toLowerCase()]));
    const out: OptionValues = {};
    for (const o of options) {
      const v = given.get(o.name.toLowerCase());
      const match = o.values.find((x) => x.toLowerCase() === v);
      if (match === undefined) throw new OptionsError(`Choose a ${o.name} from the list for every combination.`);
      out[o.name] = match;
    }
    if (given.size !== options.length) throw new OptionsError("A combination has a choice for an option that is not listed.");
    return out;
  };

  const byId = new Map(current.map((v) => [v.id, v]));
  // Position by position, so that renaming an option itself (Color → Colour) still finds its combinations.
  const oldKey = (v: BaseRow): string => comboKey(oldOptions, parseOptionValues(v.option_values) ?? {});
  const claimed = new Set<string>(wanted.map((w) => w.id).filter((x): x is string => Boolean(x && byId.has(x))));
  const byKey = new Map(current.filter((v) => !claimed.has(v.id)).map((v) => [oldKey(v), v]));
  const used = new Set<string>();
  const seenKeys = new Set<string>();

  const rows: Planned[] = wanted.map((w) => {
    const values = canonical(w.values);
    const key = comboKey(options, values);
    if (seenKeys.has(key)) throw new OptionsError("The same combination is listed twice.");
    seenKeys.add(key);
    let existing = (w.id ? byId.get(w.id) : undefined) ?? (options.length === oldOptions.length ? byKey.get(key) : undefined) ?? null;
    if (existing && used.has(existing.id)) existing = null;
    if (existing) used.add(existing.id);
    return {
      id: existing?.id ?? randomUUID(),
      existing,
      values,
      name: variantName(parent.name, options, values),
      sku: w.sku !== undefined ? blank(w.sku) : (existing?.sku ?? null),
      barcode: w.barcode !== undefined ? blank(w.barcode) : (existing?.barcode ?? null),
      price: w.unit_price_minor ?? (existing ? Number(existing.unit_price_minor) : price),
      cost: w.cost_minor ?? (existing ? Number(existing.cost_minor) : cost),
      opening: existing ? 0 : (w.stock_on_hand ?? 0),
      reorder: w.reorder_point ?? (existing ? Number(existing.reorder_point) : Number(parent.reorder_point)),
      active: w.active ?? (existing ? Boolean(existing.active) : true),
      track: setup.track_stock ?? (existing ? Boolean(existing.track_stock) : trackDefault),
    };
  });

  const removed = current.filter((v) => !used.has(v.id));
  for (const v of removed) {
    if (Number(v.stock_reserved) !== 0) throw new OptionsError(`Some of "${v.name}" is set aside for an order, a quote or a job, so it cannot be removed yet.`);
    if (Number(v.stock_on_hand) !== 0) throw new OptionsError(`"${v.name}" has ${v.stock_on_hand} in stock. Set its stock to zero before removing it.`);
  }

  await assertCodesFree(dataId, parent, rows, removed, options.length > 0);
  return { parent, options, rows, removed };
}

/** No SKU or barcode may sit on two live products, including two rows of the same save. */
async function assertCodesFree(dataId: string, parent: BaseRow, rows: Planned[], removed: BaseRow[], grouping: boolean): Promise<void> {
  const skus = rows.flatMap((r) => (r.sku ? [r.sku] : []));
  const codes = rows.flatMap((r) => (r.barcode ? [r.barcode] : []));
  const twiceSku = skus.find((s, i) => skus.indexOf(s) !== i);
  if (twiceSku) throw new OptionsError(`SKU "${twiceSku}" is on two combinations`);
  const twiceCode = codes.find((c, i) => codes.indexOf(c) !== i);
  if (twiceCode) throw new OptionsError(`Barcode "${twiceCode}" is on two combinations`);
  const own = [...rows.map((r) => r.id), ...removed.map((r) => r.id)];
  if (skus.length > 0) {
    // The product itself keeps its SKU (it works as a style code), so no combination may repeat it.
    const dup = await queryOne<{ sku: string }>(`SELECT sku FROM products WHERE user_id = $1 AND sku = ANY($2::text[]) AND deleted_at IS NULL AND NOT (id = ANY($3::text[])) LIMIT 1`, [dataId, skus, own]);
    if (dup) throw new OptionsError(`SKU "${dup.sku}" is already in use`);
  }
  if (codes.length > 0) {
    // The product's own barcode is cleared when it gets options, so it may move to a combination.
    const ignore = grouping ? [...own, parent.id] : own;
    const dup = await queryOne<{ name: string }>(`SELECT name FROM products WHERE user_id = $1 AND barcode = ANY($2::text[]) AND deleted_at IS NULL AND NOT (id = ANY($3::text[])) LIMIT 1`, [dataId, codes, ignore]);
    if (dup) throw new OptionsError(`That barcode is already on "${dup.name}"`);
  }
}

/** Write a plan in one transaction. */
export async function applyOptionPlan(dataId: string, plan: OptionPlan, actorId?: string | null): Promise<void> {
  const { parent, options, rows, removed } = plan;
  const recost = rows.filter((r) => r.existing && Number(r.existing.cost_minor) !== r.cost).map((r) => r.id);
  // What already moved is booked at the old cost first.
  if (recost.length > 0) await (await import("@/lib/ledger/posting")).postStockBeforeRecost(dataId, recost);

  await withRetry(() =>
    transaction(async (c) => {
      for (const v of removed) {
        await c.query(
          `UPDATE products SET deleted_at = NOW(), active = FALSE, updated_at = NOW(), sku = CASE WHEN sku IS NULL THEN NULL ELSE sku || '~deleted~' || $3 END
            WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
          [v.id, dataId, v.id.slice(0, 8)]
        );
      }
      // Cleared first so that two combinations can swap codes without clashing part way.
      for (const r of rows) {
        if (r.existing && r.existing.sku !== r.sku) await c.query(`UPDATE products SET sku = NULL WHERE id = $1 AND user_id = $2`, [r.id, dataId]);
      }
      for (const r of rows) {
        const values = JSON.stringify(r.values);
        if (r.existing) {
          await c.query(
            `UPDATE products SET name = $3, option_values = $4, sku = $5, barcode = $6, unit_price_minor = $7, cost_minor = $8, reorder_point = $9,
                    active = $10, track_stock = $11, updated_at = NOW()
              WHERE id = $1 AND user_id = $2`,
            [r.id, dataId, r.name, values, r.sku, r.barcode, r.price, r.cost, r.reorder, r.active, r.track]
          );
          continue;
        }
        const opening = r.track ? r.opening : 0;
        await c.query(
          `INSERT INTO products (id, user_id, parent_id, option_values, sku, barcode, name, description, kind, unit, unit_price_minor, cost_minor, currency,
              tax_rate_bp, track_stock, stock_on_hand, stock_reserved, reorder_point, active, preferred_supplier_id, pos_quick_key, pos_category, is_gift_card,
              hsn_sac_code, tax_category, weight_grams, hs_code)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 0, $17, $18, $19, $20, $21, FALSE, $22, $23, $24, $25)`,
          [r.id, dataId, parent.id, values, r.sku, r.barcode, r.name, parent.description, parent.kind, parent.unit, r.price, r.cost, parent.currency,
            parent.tax_rate_bp, r.track, opening, r.reorder, r.active && Boolean(parent.active), parent.preferred_supplier_id, parent.pos_quick_key === true, parent.pos_category,
            parent.hsn_sac_code, parent.tax_category, parent.weight_grams, parent.hs_code]
        );
        if (opening > 0) {
          await c.query(
            `INSERT INTO stock_movements (id, user_id, product_id, kind, qty, ref_kind, ref_id, note, created_by)
             VALUES ($1, $2, $3, 'receive', $4, 'manual', NULL, $5, $6)`,
            [randomUUID(), dataId, r.id, opening, OPENING_STOCK_NOTE, actorId ?? null]
          );
        }
      }
      if (options.length > 0) {
        await c.query(`UPDATE products SET options = $3, track_stock = FALSE, barcode = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [parent.id, dataId, JSON.stringify(options)]);
      } else {
        await c.query(`UPDATE products SET options = NULL, track_stock = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [parent.id, dataId, removed.some((v) => v.track_stock)]);
      }
    })
  );
  // With more than one location, the opening stock has to show at the default one straight away (the till reads it there).
  if (rows.some((r) => !r.existing && r.opening > 0)) await (await import("./locations")).ensureLevelsBackfilled(dataId).catch((err) => console.warn("[products] could not place opening stock at a location:", err instanceof Error ? err.message : err));
  for (const r of rows) {
    if (!r.existing) void emitEvent(dataId, { type: "product.created", entity: "product", entityId: r.id, data: { name: r.name, sku: r.sku, kind: parent.kind } });
  }
}

export async function saveProductOptions(dataId: string, parentId: string, setup: OptionSetup, actorId?: string | null): Promise<void> {
  await applyOptionPlan(dataId, await planProductOptions(dataId, parentId, setup), actorId);
}

/**
 * Copy what a group and its combinations share (name, description, unit, tax, till category …) onto the
 * combinations. `active` and `track_stock` are only changed when given, so a single combination keeps its own.
 */
export async function syncVariants(dataId: string, parentId: string, changed: { active?: boolean; track_stock?: boolean } = {}): Promise<void> {
  const parent = await queryOne<BaseRow>(`SELECT ${COLS} FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [parentId, dataId]);
  const options = parseOptions(parent?.options);
  if (!parent || !options) return;
  for (const v of await loadVariantRows(dataId, parentId)) {
    const sets = [
      "name = $3", "description = $4", "kind = $5", "unit = $6", "currency = $7", "tax_rate_bp = $8", "preferred_supplier_id = $9",
      "pos_quick_key = $10", "pos_category = $11", "hsn_sac_code = $12", "tax_category = $13", "weight_grams = $14", "hs_code = $15", "updated_at = NOW()",
    ];
    const params: unknown[] = [
      v.id, dataId, variantName(parent.name, options, parseOptionValues(v.option_values) ?? {}), parent.description, parent.kind, parent.unit, parent.currency,
      parent.tax_rate_bp, parent.preferred_supplier_id, parent.pos_quick_key === true, parent.pos_category, parent.hsn_sac_code, parent.tax_category, parent.weight_grams, parent.hs_code,
    ];
    for (const [col, value] of Object.entries(changed)) {
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${col} = $${params.length}`);
    }
    await query(`UPDATE products SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2`, params);
  }
}

/** Refuse a group where one product is needed (ordering from a supplier, checking equipment out, stock changes). */
export async function assertNotGroups(dataId: string, ids: ReadonlyArray<string | null | undefined>): Promise<void> {
  const uniq = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (uniq.length === 0) return;
  const group = await queryOne<{ name: string }>(
    `SELECT name FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND options IS NOT NULL AND deleted_at IS NULL LIMIT 1`,
    [dataId, uniq]
  );
  if (group) throw new OptionsError(`"${group.name}" comes in options. Choose which one first.`);
}

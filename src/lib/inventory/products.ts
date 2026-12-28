import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { likeContains } from "@/lib/like";
import { CurrencySchema } from "@/lib/money/items";
import { resolveCurrency } from "@/lib/money/workspace-currency";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { parseOptions, parseOptionValues, sortVariants, type OptionValues, type ProductOption } from "./options.shared";
import { OptionsError, syncVariants } from "./variants";
import { partialOf } from "@/lib/validation/partial";

/**
 * Pricebook / inventory products. Money is minor units; `tax_rate_bp` is basis
 * points. Stock columns live on the row (on_hand / reserved) and every change
 * is mirrored in `stock_movements` (see ./stock.ts).
 */

export const PRODUCT_KINDS = ["product", "service", "rental"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export interface ProductRow {
  id: string;
  user_id: string;
  sku: string | null;
  name: string;
  description: string | null;
  kind: ProductKind;
  unit: string;
  unit_price_minor: string | number;
  cost_minor: string | number;
  currency: string;
  tax_rate_bp: number;
  track_stock: boolean;
  stock_on_hand: number;
  stock_reserved: number;
  reorder_point: number;
  preferred_supplier_id?: string | null;
  last_cost_minor?: string | number | null;
  barcode?: string | null;
  pos_quick_key?: boolean | null;
  pos_category?: string | null;
  is_gift_card?: boolean | null;
  /** Set on one combination of a product with options. */
  parent_id?: string | null;
  /** JSON; set on a product with options. */
  options?: string | null;
  /** JSON; this combination's choices. */
  option_values?: string | null;
  active: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProductDTO {
  id: string;
  sku: string | null;
  name: string;
  description: string | null;
  kind: ProductKind;
  unit: string;
  unit_price_minor: number;
  cost_minor: number;
  currency: string;
  tax_rate_bp: number;
  track_stock: boolean;
  stock_on_hand: number;
  stock_reserved: number;
  /** on_hand − reserved; what can still be promised. */
  stock_available: number;
  reorder_point: number;
  low_stock: boolean;
  /** Supplier reorder suggestions group by; null = unassigned. */
  preferred_supplier_id: string | null;
  /** Unit cost on the most recent receipt (null until something was received). */
  last_cost_minor: number | null;
  /** Scanned at the till (and matched before the SKU). Unique per workspace. */
  barcode: string | null;
  /** Shown on the till's quick-key grid. */
  pos_quick_key: boolean;
  /** Till category tab; null = none. */
  pos_category: string | null;
  /** Selling it issues a gift card (code and balance) instead of counting as ordinary sales. */
  is_gift_card: boolean;
  /** The product this is one combination of; null for everything else. */
  parent_id: string | null;
  /** The choices a product with options offers. Such a product is not sold or stocked itself. */
  options: ProductOption[] | null;
  /** This combination's choice for each option. */
  option_values: OptionValues | null;
  /** Only on a grouped list: the combinations of a product with options. */
  variants?: ProductDTO[];
  active: boolean;
  created_at: string;
  updated_at: string;
}

/** Pure: a tracked product is low when what's available is at or under the reorder point. */
export function isLowStock(p: { track_stock: boolean; stock_on_hand: number; stock_reserved: number; reorder_point: number }): boolean {
  if (!p.track_stock) return false;
  return availableQty(p) <= Number(p.reorder_point);
}

export function availableQty(p: { stock_on_hand: number; stock_reserved: number }): number {
  return Number(p.stock_on_hand) - Number(p.stock_reserved);
}

export function toProductDTO(r: ProductRow): ProductDTO {
  const stock_on_hand = Number(r.stock_on_hand);
  const stock_reserved = Number(r.stock_reserved);
  const reorder_point = Number(r.reorder_point);
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    description: r.description,
    kind: r.kind,
    unit: r.unit,
    unit_price_minor: Number(r.unit_price_minor),
    cost_minor: Number(r.cost_minor),
    currency: r.currency,
    tax_rate_bp: Number(r.tax_rate_bp),
    track_stock: Boolean(r.track_stock),
    stock_on_hand,
    stock_reserved,
    stock_available: stock_on_hand - stock_reserved,
    reorder_point,
    low_stock: isLowStock({ track_stock: Boolean(r.track_stock), stock_on_hand, stock_reserved, reorder_point }),
    preferred_supplier_id: r.preferred_supplier_id ?? null,
    last_cost_minor: r.last_cost_minor === null || r.last_cost_minor === undefined ? null : Number(r.last_cost_minor),
    barcode: r.barcode ?? null,
    pos_quick_key: r.pos_quick_key === true,
    pos_category: r.pos_category ?? null,
    is_gift_card: r.is_gift_card === true,
    parent_id: r.parent_id ?? null,
    options: parseOptions(r.options),
    option_values: parseOptionValues(r.option_values),
    active: Boolean(r.active),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

const COLS =
  "id, user_id, sku, name, description, kind, unit, unit_price_minor, cost_minor, currency, tax_rate_bp, track_stock, stock_on_hand, stock_reserved, reorder_point, preferred_supplier_id, last_cost_minor, barcode, pos_quick_key, pos_category, is_gift_card, parent_id, options, option_values, active, deleted_at, created_at, updated_at";

export const ProductInputSchema = z
  .object({
    sku: z.string().trim().max(64).nullable().optional(),
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(4000).nullable().optional(),
    kind: z.enum(PRODUCT_KINDS).default("product"),
    unit: z.string().trim().min(1).max(32).default("each"),
    unit_price_minor: z.number().int().min(0).max(1_000_000_000_000).default(0),
    cost_minor: z.number().int().min(0).max(1_000_000_000_000).default(0),
    /** Omitted: the workspace currency (resolved in createProduct). */
    currency: CurrencySchema.optional(),
    tax_rate_bp: z.number().int().min(0).max(10_000).default(0),
    track_stock: z.boolean().default(false),
    stock_on_hand: z.number().int().min(0).max(100_000_000).default(0),
    reorder_point: z.number().int().min(0).max(100_000_000).default(0),
    preferred_supplier_id: z.string().max(100).nullable().optional(),
    /** Printed or scanned code the till matches first. Unique per workspace. */
    barcode: z.string().trim().max(100).nullable().optional(),
    pos_quick_key: z.boolean().optional(),
    pos_category: z.string().trim().max(60).nullable().optional(),
    /** A gift card product: selling it issues a card. It never tracks stock and carries no tax. */
    is_gift_card: z.boolean().optional(),
    active: z.boolean().default(true),
  })
  .strict();
export type ProductInput = z.infer<typeof ProductInputSchema>;

export const ProductPatchSchema = partialOf(ProductInputSchema).strict();
export type ProductPatch = z.infer<typeof ProductPatchSchema>;

export interface ListProductsOpts {
  q?: string;
  low?: boolean;
  kind?: ProductKind;
  includeInactive?: boolean;
  limit?: number;
  /** "name" (default) or "created" (newest first, cursor-friendly). */
  order?: "name" | "created";
  cursor?: Cursor | null;
  /**
   * Default: what can be sold or stocked (each combination on its own, never the product that groups them).
   * Grouped: one entry per product, with its combinations inside.
   */
  grouped?: boolean;
}

export async function listProducts(dataId: string, opts: ListProductsOpts = {}): Promise<ProductDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM products WHERE user_id = $1 AND deleted_at IS NULL`;
  sql += opts.grouped ? ` AND parent_id IS NULL` : ` AND options IS NULL`;
  if (!opts.includeInactive) sql += ` AND active = TRUE`;
  /* In a grouped list a product also matches when one of its combinations does. */
  const orVariant = (condition: string): string =>
    opts.grouped ? ` OR EXISTS (SELECT 1 FROM products v WHERE v.user_id = $1 AND v.parent_id = products.id AND v.deleted_at IS NULL AND ${condition})` : "";
  if (opts.kind) {
    params.push(opts.kind);
    sql += ` AND kind = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim().toLowerCase().slice(0, 200)));
    const n = `$${params.length}`;
    sql += ` AND (lower(name) LIKE ${n} OR lower(COALESCE(sku, '')) LIKE ${n} OR lower(COALESCE(description, '')) LIKE ${n}${orVariant(`(lower(v.name) LIKE ${n} OR lower(COALESCE(v.sku, '')) LIKE ${n} OR lower(COALESCE(v.barcode, '')) LIKE ${n})`)})`;
  }
  if (opts.low) sql += ` AND ((track_stock = TRUE AND (stock_on_hand - stock_reserved) <= reorder_point)${orVariant("v.track_stock = TRUE AND v.active = TRUE AND (v.stock_on_hand - v.stock_reserved) <= v.reorder_point")})`;
  if (opts.order === "created") sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  sql += opts.order === "created" ? ` ORDER BY ${keysetOrder()} LIMIT $${params.length}` : ` ORDER BY name ASC LIMIT $${params.length}`;
  const out = (await query<ProductRow>(sql, params)).map(toProductDTO);
  if (opts.grouped) await attachVariants(dataId, out, Boolean(opts.includeInactive));
  return out;
}

/** The combinations of each product with options, in the order the choices are listed. */
async function attachVariants(dataId: string, products: ProductDTO[], includeInactive: boolean): Promise<void> {
  const groups = products.filter((p) => p.options);
  if (groups.length === 0) return;
  const rows = await query<ProductRow>(
    `SELECT ${COLS} FROM products WHERE user_id = $1 AND parent_id = ANY($2::text[]) AND deleted_at IS NULL${includeInactive ? "" : " AND active = TRUE"} ORDER BY name ASC`,
    [dataId, groups.map((g) => g.id)]
  );
  const byParent = new Map<string, ProductDTO[]>();
  for (const v of rows.map(toProductDTO)) byParent.set(v.parent_id!, [...(byParent.get(v.parent_id!) ?? []), v]);
  for (const g of groups) g.variants = sortVariants(g.options!, byParent.get(g.id) ?? []);
}

/** Tracked products at or below their reorder point. */
export async function listLowStock(dataId: string, limit = 100): Promise<ProductDTO[]> {
  return listProducts(dataId, { low: true, limit });
}

export async function getProduct(dataId: string, id: string): Promise<ProductDTO | null> {
  const row = await queryOne<ProductRow>(`SELECT ${COLS} FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, dataId]);
  return row ? toProductDTO(row) : null;
}

export async function getProductsByIds(dataId: string, ids: string[]): Promise<Map<string, ProductDTO>> {
  const out = new Map<string, ProductDTO>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return out;
  const rows = await query<ProductRow>(
    `SELECT ${COLS} FROM products WHERE user_id = $1 AND deleted_at IS NULL AND id = ANY($2::text[])`,
    [dataId, uniq]
  );
  for (const r of rows) out.set(r.id, toProductDTO(r));
  return out;
}

async function assertSkuFree(dataId: string, sku: string | null | undefined, exceptId?: string): Promise<void> {
  if (!sku) return;
  const dup = await queryOne<{ id: string }>(
    `SELECT id FROM products WHERE user_id = $1 AND sku = $2 AND deleted_at IS NULL${exceptId ? " AND id <> $3" : ""}`,
    exceptId ? [dataId, sku, exceptId] : [dataId, sku]
  );
  if (dup) throw new Error(`SKU "${sku}" is already in use`);
}

/** A barcode may sit on one live product per workspace. */
async function assertBarcodeFree(dataId: string, barcode: string | null | undefined, exceptId?: string): Promise<void> {
  if (!barcode) return;
  const dup = await queryOne<{ id: string; name: string }>(
    `SELECT id, name FROM products WHERE user_id = $1 AND barcode = $2 AND deleted_at IS NULL${exceptId ? " AND id <> $3" : ""} LIMIT 1`,
    exceptId ? [dataId, barcode, exceptId] : [dataId, barcode]
  );
  if (dup) throw new Error(`That barcode is already on "${dup.name}"`);
}

export async function createProduct(dataId: string, input: ProductInput, actorId?: string | null): Promise<ProductDTO> {
  const sku = input.sku?.trim() || null;
  await assertSkuFree(dataId, sku);
  const barcode = input.barcode?.trim() || null;
  await assertBarcodeFree(dataId, barcode);
  // A gift card is money owed to its holder, not stock and not taxed goods.
  const gift = input.is_gift_card === true;
  const track = gift ? false : input.track_stock;
  const taxBp = gift ? 0 : input.tax_rate_bp;
  const id = randomUUID();
  const currency = await resolveCurrency(dataId, input.currency);
  await query(
    `INSERT INTO products (id, user_id, sku, name, description, kind, unit, unit_price_minor, cost_minor, currency, tax_rate_bp,
       track_stock, stock_on_hand, stock_reserved, reorder_point, active, preferred_supplier_id, barcode, pos_quick_key, pos_category, is_gift_card)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, $14, $15, $16, $17, $18, $19, $20)`,
    [
      id, dataId, sku, input.name, input.description ?? null, input.kind, input.unit, input.unit_price_minor, input.cost_minor,
      currency, taxBp, track, track ? input.stock_on_hand : 0, input.reorder_point, input.active, input.preferred_supplier_id ?? null,
      barcode, input.pos_quick_key === true, input.pos_category?.trim() || null, gift,
    ]
  );
  if (track && input.stock_on_hand > 0) {
    await query(
      `INSERT INTO stock_movements (id, user_id, product_id, kind, qty, ref_kind, ref_id, note, created_by)
       VALUES ($1, $2, $3, 'receive', $4, 'manual', NULL, 'Opening stock', $5)`,
      [randomUUID(), dataId, id, input.stock_on_hand, actorId ?? null]
    );
  }
  const p = await getProduct(dataId, id);
  if (!p) throw new Error("Product vanished after insert");
  void emitEvent(dataId, { type: "product.created", entity: "product", entityId: id, data: { name: p.name, sku: p.sku, kind: p.kind } });
  return p;
}

/**
 * Patch a product. `stock_on_hand` is NOT patchable here — use adjustStock so
 * the ledger stays truthful.
 */
export async function updateProduct(dataId: string, id: string, patch: ProductPatch): Promise<ProductDTO> {
  const existing = await getProduct(dataId, id);
  if (!existing) throw new Error("Product not found");
  const group = existing.options !== null;
  if (group) {
    if (patch.barcode?.trim()) throw new OptionsError("This product comes in options. Give each choice its own barcode.");
    if (patch.is_gift_card === true) throw new OptionsError("A product with options cannot be a gift card.");
  }
  if (existing.parent_id) {
    // These are the same for every combination and are copied from the main product.
    const shared = ["name", "description", "kind", "unit", "currency", "tax_rate_bp", "is_gift_card"] as const;
    if (shared.some((k) => patch[k] !== undefined && (patch[k] ?? null) !== (existing[k] ?? null))) throw new OptionsError("This is one choice of a product with options. Change that on the main product.");
  }
  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [id, dataId];
  const push = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.sku !== undefined) {
    const sku = patch.sku?.trim() || null;
    await assertSkuFree(dataId, sku, id);
    push("sku", sku);
  }
  if (patch.barcode !== undefined) {
    const code = patch.barcode?.trim() || null;
    await assertBarcodeFree(dataId, code, id);
    push("barcode", code);
  }
  if (patch.pos_quick_key !== undefined) push("pos_quick_key", patch.pos_quick_key);
  if (patch.pos_category !== undefined) push("pos_category", patch.pos_category?.trim() || null);
  if (patch.is_gift_card !== undefined) {
    push("is_gift_card", patch.is_gift_card);
    if (patch.is_gift_card) {
      // Cannot be stock-tracked or taxed as goods; stock tracking cannot be switched on again below.
      push("track_stock", false);
      push("tax_rate_bp", 0);
    }
  }
  if (patch.name !== undefined) push("name", patch.name);
  if (patch.description !== undefined) push("description", patch.description);
  if (patch.kind !== undefined) push("kind", patch.kind);
  if (patch.unit !== undefined) push("unit", patch.unit);
  if (patch.unit_price_minor !== undefined) push("unit_price_minor", patch.unit_price_minor);
  if (patch.cost_minor !== undefined) {
    // What already moved is booked at the old cost first (see postStockBeforeRecost).
    if (patch.cost_minor !== existing.cost_minor) await (await import("@/lib/ledger/posting")).postStockBeforeRecost(dataId, [id]);
    push("cost_minor", patch.cost_minor);
  }
  if (patch.currency !== undefined) push("currency", patch.currency);
  const giftNow = patch.is_gift_card ?? existing.is_gift_card;
  if (patch.tax_rate_bp !== undefined && !(patch.is_gift_card === true) ) push("tax_rate_bp", giftNow ? 0 : patch.tax_rate_bp);
  // A product with options never counts stock itself; the setting goes to its combinations below.
  if (patch.track_stock !== undefined && !(patch.is_gift_card === true) && !group) push("track_stock", giftNow ? false : patch.track_stock);
  if (patch.reorder_point !== undefined) push("reorder_point", patch.reorder_point);
  if (patch.preferred_supplier_id !== undefined) push("preferred_supplier_id", patch.preferred_supplier_id);
  if (patch.active !== undefined) push("active", patch.active);
  await query(`UPDATE products SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, params);
  if (group) await syncVariants(dataId, id, { active: patch.active !== undefined && patch.active !== existing.active ? patch.active : undefined, track_stock: patch.track_stock });
  const out = await getProduct(dataId, id);
  if (!out) throw new Error("Product not found");
  return out;
}

/** Soft delete. The SKU is suffixed so it can be reused by a new product. */
export async function deleteProduct(dataId: string, id: string): Promise<boolean> {
  const existing = await getProduct(dataId, id);
  if (!existing) return false;
  if (existing.options) {
    for (const v of await query<{ id: string }>(`SELECT id FROM products WHERE user_id = $1 AND parent_id = $2 AND deleted_at IS NULL`, [dataId, id])) await deleteProduct(dataId, v.id);
  }
  await query(
    `UPDATE products SET deleted_at = NOW(), active = FALSE, updated_at = NOW(),
            sku = CASE WHEN sku IS NULL THEN NULL ELSE sku || '~deleted~' || $3 END
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [id, dataId, id.slice(0, 8)]
  );
  return true;
}

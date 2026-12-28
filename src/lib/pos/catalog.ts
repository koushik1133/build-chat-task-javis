import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { PosError } from "./registers";
import { parseOptions, parseOptionValues, sortVariants } from "@/lib/inventory/options.shared";

/**
 * Product lookup for the till: a barcode fast path (exact match on the
 * indexed column, then SKU), free-text search and the quick-key grid.
 * Availability is reported for the register's location when one is given.
 */

export interface PosProduct {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  kind: string;
  unit_price_minor: number;
  currency: string;
  tax_rate_bp: number;
  track_stock: boolean;
  /** Units that can still be sold at the register's location (org-wide when the org has no locations). */
  available: number | null;
  quick_key: boolean;
  category: string | null;
  is_gift_card: boolean;
  /** Set on one choice (a size, a colour) of a product with options; the till shows those under one tile. */
  parent_id: string | null;
  parent_name: string | null;
  /** "S / Red" */
  option_label: string | null;
}

interface Row {
  parent_id: string | null;
  parent_name: string | null;
  option_values: string | null;
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  kind: string;
  unit_price_minor: string | number;
  currency: string;
  tax_rate_bp: number;
  track_stock: boolean;
  stock_on_hand: number;
  stock_reserved: number;
  pos_quick_key: boolean | null;
  pos_category: string | null;
  is_gift_card: boolean | null;
  lvl_on_hand: number | null;
  lvl_reserved: number | null;
}

const COLS = `p.id, p.name, p.sku, p.barcode, p.kind, p.unit_price_minor, p.currency, p.tax_rate_bp, p.track_stock, p.stock_on_hand, p.stock_reserved, p.pos_quick_key, p.pos_category, p.is_gift_card, p.parent_id, p.option_values,
  (SELECT g.name FROM products g WHERE g.id = p.parent_id AND g.user_id = p.user_id) AS parent_name`;

function toPosProduct(r: Row, hasLocation: boolean): PosProduct {
  const available = !r.track_stock ? null : hasLocation ? Number(r.lvl_on_hand ?? 0) - Number(r.lvl_reserved ?? 0) : Number(r.stock_on_hand) - Number(r.stock_reserved);
  return {
    id: r.id,
    name: r.name,
    sku: r.sku,
    barcode: r.barcode,
    kind: r.kind,
    unit_price_minor: Number(r.unit_price_minor),
    currency: r.currency,
    tax_rate_bp: Number(r.tax_rate_bp ?? 0),
    track_stock: Boolean(r.track_stock),
    available,
    quick_key: r.pos_quick_key === true,
    category: r.pos_category,
    is_gift_card: r.is_gift_card === true,
    parent_id: r.parent_id ?? null,
    parent_name: r.parent_name ?? null,
    option_label: r.parent_id ? Object.values(parseOptionValues(r.option_values) ?? {}).join(" / ") : null,
  };
}

function from(locationId: string | null, params: unknown[]): string {
  if (!locationId) return `SELECT ${COLS}, NULL::int AS lvl_on_hand, NULL::int AS lvl_reserved FROM products p`;
  params.push(locationId);
  return `SELECT ${COLS}, l.on_hand AS lvl_on_hand, l.reserved AS lvl_reserved FROM products p LEFT JOIN stock_levels l ON l.user_id = p.user_id AND l.product_id = p.id AND l.location_id = $${params.length}`;
}

const esc = (s: string): string => s.replace(/[%_\\]/g, "\\$&");

/** Exact barcode (then SKU) match. One indexed read; this is what a scanner hits. */
export async function findByBarcode(dataId: string, code: string, locationId: string | null): Promise<PosProduct | null> {
  const c = code.trim().slice(0, 100);
  if (!c) return null;
  const params: unknown[] = [dataId];
  const base = from(locationId, params);
  params.push(c);
  const n = params.length;
  // A product with options is never rung up itself: its choices carry the codes.
  const byBarcode = await queryOne<Row>(`${base} WHERE p.user_id = $1 AND p.barcode = $${n} AND p.deleted_at IS NULL AND p.active = TRUE AND p.options IS NULL LIMIT 1`, params);
  if (byBarcode) return toPosProduct(byBarcode, Boolean(locationId));
  const bySku = await queryOne<Row>(`${base} WHERE p.user_id = $1 AND p.sku = $${n} AND p.deleted_at IS NULL AND p.active = TRUE AND p.options IS NULL LIMIT 1`, params);
  return bySku ? toPosProduct(bySku, Boolean(locationId)) : null;
}

export interface PosProductQuery {
  q?: string | null;
  category?: string | null;
  quickOnly?: boolean;
  /** Only the choices of this product. */
  parentId?: string | null;
  locationId?: string | null;
  limit?: number;
}

export async function searchPosProducts(dataId: string, opts: PosProductQuery = {}): Promise<PosProduct[]> {
  const params: unknown[] = [dataId];
  let sql = `${from(opts.locationId ?? null, params)} WHERE p.user_id = $1 AND p.deleted_at IS NULL AND p.active = TRUE AND p.options IS NULL`;
  if (opts.parentId) {
    params.push(opts.parentId);
    sql += ` AND p.parent_id = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(`%${esc(opts.q.trim().toLowerCase().slice(0, 100))}%`);
    sql += ` AND (lower(p.name) LIKE $${params.length} OR lower(COALESCE(p.sku, '')) LIKE $${params.length} OR lower(COALESCE(p.barcode, '')) LIKE $${params.length})`;
  }
  if (opts.category) {
    params.push(opts.category);
    sql += ` AND p.pos_category = $${params.length}`;
  }
  if (opts.quickOnly) sql += ` AND p.pos_quick_key = TRUE`;
  params.push(Math.min(Math.max(opts.limit ?? 120, 1), 300));
  sql += ` ORDER BY COALESCE(p.pos_quick_key, FALSE) DESC, p.name ASC LIMIT $${params.length}`;
  let rows = await query<Row>(sql, params);
  if (opts.parentId) {
    // One product's choices read in the order they are listed on it (S, M, L), not alphabetically.
    const parent = await queryOne<{ options: string | null }>(`SELECT options FROM products WHERE id = $1 AND user_id = $2`, [opts.parentId, dataId]);
    rows = sortVariants(parseOptions(parent?.options) ?? [], rows.map((row) => ({ row, option_values: parseOptionValues(row.option_values) }))).map((x) => x.row);
  }
  return rows.map((r) => toPosProduct(r, Boolean(opts.locationId)));
}

export async function posCategories(dataId: string): Promise<string[]> {
  const rows = await query<{ pos_category: string }>(
    `SELECT DISTINCT pos_category FROM products WHERE user_id = $1 AND deleted_at IS NULL AND active = TRUE AND pos_category IS NOT NULL AND pos_category <> '' ORDER BY pos_category ASC LIMIT 60`,
    [dataId]
  );
  return rows.map((r) => r.pos_category);
}

export const PosProductPatchSchema = z
  .object({
    barcode: z.string().trim().max(100).nullable().optional(),
    pos_quick_key: z.boolean().optional(),
    pos_category: z.string().trim().max(60).nullable().optional(),
  })
  .strict();

/** Set the POS-only fields of a product (barcode, quick key, category). Barcodes are unique per workspace. */
export async function updatePosProduct(dataId: string, id: string, patch: z.infer<typeof PosProductPatchSchema>): Promise<PosProduct> {
  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [id, dataId];
  let guard = "";
  if (patch.barcode !== undefined) {
    const code = patch.barcode?.trim() || null;
    if (code) {
      const group = await queryOne<{ id: string }>(`SELECT id FROM products WHERE id = $1 AND user_id = $2 AND options IS NOT NULL`, [id, dataId]);
      if (group) throw new PosError(409, "choose_option", "This product comes in options. Give each choice its own barcode.");
      const clash = await queryOne<{ id: string; name: string }>(`SELECT id, name FROM products WHERE user_id = $1 AND barcode = $2 AND id <> $3 AND deleted_at IS NULL LIMIT 1`, [dataId, code, id]);
      if (clash) throw new PosError(409, "barcode_taken", `That barcode is already on "${clash.name}"`);
    }
    params.push(code);
    sets.push(`barcode = $${params.length}`);
    // Claimed in the same statement, so two cashiers saving the same code at once cannot both win.
    if (code) guard = ` AND NOT EXISTS (SELECT 1 FROM products x WHERE x.user_id = $2 AND x.barcode = $${params.length} AND x.id <> $1 AND x.deleted_at IS NULL)`;
  }
  if (patch.pos_quick_key !== undefined) {
    params.push(patch.pos_quick_key);
    sets.push(`pos_quick_key = $${params.length}`);
  }
  if (patch.pos_category !== undefined) {
    params.push(patch.pos_category?.trim() || null);
    sets.push(`pos_category = $${params.length}`);
  }
  const rows = await query<{ id: string }>(`UPDATE products SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL${guard} RETURNING id`, params);
  if (rows.length === 0) {
    const exists = await queryOne<{ id: string }>(`SELECT id FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, dataId]);
    if (exists && guard) throw new PosError(409, "barcode_taken", "That barcode is already on another product");
    throw new PosError(404, "not_found", "Product not found");
  }
  const p: unknown[] = [dataId];
  const row = await queryOne<Row>(`${from(null, p)} WHERE p.user_id = $1 AND p.id = $2`, [dataId, id]);
  if (!row) throw new PosError(404, "not_found", "Product not found");
  return toPosProduct(row, false);
}

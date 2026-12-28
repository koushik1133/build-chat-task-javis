import { query } from "@/lib/dsql";
import { expandKitItems, type KitDef } from "./pure";

/**
 * Hook used by the stock ledger (src/lib/inventory/stock.ts) at its single
 * consumption/reservation choke point. One cheap lookup tells the ledger
 * whether any line is a kit (sold as its components) or lot/serial tracked.
 * For ordinary products it returns the caller's own array untouched, so the
 * existing fast path is unchanged. Deliberately imports nothing from the
 * inventory module (the ledger imports this file).
 */

export interface LedgerHints<T> {
  /** Line items with kit lines replaced by their component lines. */
  items: T[];
  /** Products (after expansion) that are lot or serial tracked. */
  lotTracked: Set<string>;
}

interface HintRow {
  id: string;
  is_kit: boolean | null;
  tracking: string | null;
}

async function loadKitDefs(dataId: string, kitIds: string[]): Promise<Map<string, KitDef>> {
  const rows = await query<{ product_id: string; output_qty: number | string; component_product_id: string; qty: number | string; optional: boolean }>(
    `SELECT b.product_id, b.output_qty, l.component_product_id, l.qty, l.optional
       FROM boms b JOIN bom_lines l ON l.bom_id = b.id AND l.user_id = b.user_id
      WHERE b.user_id = $1 AND b.status = 'active' AND b.product_id = ANY($2::text[])
      ORDER BY l.sort ASC, l.created_at ASC`,
    [dataId, kitIds]
  );
  const out = new Map<string, KitDef & { lines: Array<{ component_product_id: string; qty: number; optional: boolean }> }>();
  for (const r of rows) {
    // Optional kit components never block (or get consumed by) a sale.
    if (r.optional === true) continue;
    const def = out.get(r.product_id) ?? { output_qty: Number(r.output_qty) || 1, lines: [] };
    def.lines.push({ component_product_id: r.component_product_id, qty: Number(r.qty), optional: false });
    out.set(r.product_id, def);
  }
  return out;
}

/** Active kit definitions for the given products (only products flagged `is_kit` with an active BOM). */
export async function kitDefsFor(dataId: string, productIds: readonly string[]): Promise<Map<string, KitDef>> {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const rows = await query<HintRow>(`SELECT id, is_kit, tracking FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND is_kit = TRUE`, [dataId, ids]);
  const kitIds = rows.filter((r) => r.is_kit === true).map((r) => r.id);
  return kitIds.length > 0 ? loadKitDefs(dataId, kitIds) : new Map();
}

export async function ledgerHints<T extends { qty: number; product_id?: string | null }>(dataId: string, items: ReadonlyArray<T>): Promise<LedgerHints<T>> {
  const lotTracked = new Set<string>();
  const passthrough: LedgerHints<T> = { items: items as T[], lotTracked };
  const kits = new Map<string, KitDef>();
  const seen = new Set<string>();
  let current = items as T[];
  try {
    for (let round = 0; round < 4; round++) {
      const ids = [...new Set(current.map((i) => i.product_id ?? "").filter((id) => id && !seen.has(id)))];
      if (ids.length === 0) break;
      for (const id of ids) seen.add(id);
      const rows = await query<HintRow>(
        `SELECT id, is_kit, tracking FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND (is_kit = TRUE OR tracking IN ('lot', 'serial'))`,
        [dataId, ids]
      );
      const kitIds: string[] = [];
      for (const r of rows) {
        if (r.tracking === "lot" || r.tracking === "serial") lotTracked.add(r.id);
        if (r.is_kit === true) kitIds.push(r.id);
      }
      if (kitIds.length === 0) break;
      for (const [id, def] of await loadKitDefs(dataId, kitIds)) kits.set(id, def);
      current = expandKitItems(items, kits);
    }
  } catch (err) {
    // Manufacturing tables/columns not migrated yet: behave exactly as before.
    console.error("[manufacturing] ledger hints unavailable:", err instanceof Error ? err.message : err);
    return passthrough;
  }
  for (const id of kits.keys()) lotTracked.delete(id);
  return { items: current, lotTracked };
}

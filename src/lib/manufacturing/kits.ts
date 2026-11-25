import { query } from "@/lib/dsql";
import { availabilityFor } from "@/lib/inventory/levels";
import { findDefaultLocationId } from "@/lib/inventory/locations";
import { kitDefsFor } from "./ledger-hooks";
import { kitAvailability } from "./pure";

/**
 * Sellable quantity of kits = min over required components of
 * floor(available ÷ qty per kit), org-wide or at one location.
 * `null` means no tracked component limits the kit.
 */
export async function kitAvailabilityFor(dataId: string, kitIds: readonly string[], locationId?: string | null): Promise<Map<string, number | null>> {
  const kits = await kitDefsFor(dataId, kitIds);
  const out = new Map<string, number | null>();
  const comps = [...new Set([...kits.values()].flatMap((k) => k.lines.map((l) => l.component_product_id)))];
  if (comps.length === 0) return out;
  const rows = await query<{ id: string; track_stock: boolean; stock_on_hand: number; stock_reserved: number }>(
    `SELECT id, track_stock, stock_on_hand, stock_reserved FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
    [dataId, comps]
  );
  const available = new Map<string, number>();
  for (const r of rows) if (r.track_stock) available.set(r.id, Number(r.stock_on_hand) - Number(r.stock_reserved));
  if (locationId && (await findDefaultLocationId(dataId))) {
    const per = await availabilityFor(dataId, [...available.keys()]);
    for (const id of available.keys()) available.set(id, per.get(id)?.find((l) => l.location_id === locationId)?.available ?? 0);
  }
  for (const [id, def] of kits) out.set(id, kitAvailability(def, available));
  return out;
}

import { query } from "@/lib/dsql";
import { deleteInBatches } from "@/lib/db/batch";
import { recoverBills } from "./bills";
import { restaurantAvailable } from "./db";
import { extendOverstays } from "./floor";
import { sweepReservations } from "./reservations";
import { BUCKET_MS } from "./pure";

/**
 * Background work, every 1 to 5 minutes: unpaid deposit holds lapse, reminders
 * go out, no shows are marked when that is switched on, tables that overstay
 * keep their place, payments left half way are finished, old claims are pruned.
 * Each step claims its rows, so overlapping runs do nothing twice.
 */
export async function restaurantTick(now: Date = new Date()): Promise<{ expired: number; reminded: number; no_shows: number; overstays: number; bills: number }> {
  if (!(await restaurantAvailable())) return { expired: 0, reminded: 0, no_shows: 0, overstays: 0, bills: 0 };
  const res = await sweepReservations(now);
  const overstays = await extendOverstays(now);
  const bills = await recoverBills(now);
  // Yesterday's claims and pacing counts are history.
  await deleteInBatches("rest_table_claims", "bucket < $1", [Math.floor(now.getTime() / BUCKET_MS) - 96], 1000).catch(() => 0);
  await query(`DELETE FROM rest_pacing WHERE id IN (SELECT id FROM rest_pacing WHERE updated_at < $1 AND slot_key < $2 LIMIT 500)`, [new Date(now.getTime() - 7 * 86_400_000).toISOString(), new Date(now.getTime() - 7 * 86_400_000).toISOString()]).catch(() => undefined);
  return { ...res, overstays, bills };
}

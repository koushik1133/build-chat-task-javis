import { randomUUID } from "crypto";
import { query } from "@/lib/dsql";
import { parseList, RestaurantError, type Tx } from "./db";
import { BUCKET_MS, bucketsBetween, type Seating } from "./pure";

/**
 * Holding tables. A claim row per table and 15 minutes, unique per workspace:
 * two requests for the same table at the same time cannot both commit, however
 * they are interleaved.
 */

export interface ClaimOwner {
  kind: "reservation" | "tab";
  id: string;
}

export class TableTakenError extends Error {
  constructor(public readonly tableIds: string[]) {
    super("That table is already taken at that time");
    this.name = "TableTakenError";
  }
}

const cells = (tableIds: readonly string[], from: Date, to: Date): Array<{ t: string; b: number }> =>
  [...new Set(tableIds)].sort().flatMap((t) => bucketsBetween(from, to).map((b) => ({ t, b })));

async function insertCells(tx: Tx, dataId: string, list: ReadonlyArray<{ t: string; b: number }>, owner: ClaimOwner): Promise<Array<{ table_id: string; bucket: string | number }>> {
  if (list.length === 0) return [];
  const params: unknown[] = [dataId, owner.kind, owner.id];
  const values = list.map(({ t, b }) => {
    params.push(randomUUID(), t, b);
    const n = params.length;
    return `($${n - 2}, $1, $${n - 1}, $${n}, $2, $3)`;
  });
  return tx.rows(`INSERT INTO rest_table_claims (id, user_id, table_id, bucket, owner_kind, owner_id) VALUES ${values.join(", ")} ON CONFLICT (user_id, table_id, bucket) DO NOTHING RETURNING table_id, bucket`, params);
}

/** Every bucket or nothing: throws TableTakenError, so the surrounding transaction rolls back. */
export async function claimTables(tx: Tx, dataId: string, tableIds: readonly string[], from: Date, to: Date, owner: ClaimOwner): Promise<void> {
  const list = cells(tableIds, from, to);
  const got = await insertCells(tx, dataId, list, owner);
  if (got.length < list.length) throw new TableTakenError([...new Set(tableIds)]);
}

/** Whatever is still free (a table in use keeps its place in the book without touching later reservations). */
export async function claimWhatIsFree(tx: Tx, dataId: string, tableIds: readonly string[], from: Date, to: Date, owner: ClaimOwner): Promise<void> {
  await insertCells(tx, dataId, cells(tableIds, from, to), owner);
}

export async function releaseClaims(tx: Tx, dataId: string, ownerIds: readonly string[], tableIds?: readonly string[]): Promise<void> {
  if (ownerIds.length === 0) return;
  await tx.rows(`DELETE FROM rest_table_claims WHERE user_id = $1 AND owner_id = ANY($2::text[])${tableIds ? " AND table_id = ANY($3::text[])" : ""}`, tableIds ? [dataId, ownerIds, tableIds] : [dataId, ownerIds]);
}

/** Reservations holding any of these tables in a period, other than `except`. */
export async function reservedBetween(tx: Tx, dataId: string, tableIds: readonly string[], from: Date, to: Date, except: readonly string[] = []): Promise<Array<{ owner_id: string; table_id: string; bucket: number }>> {
  const b = bucketsBetween(from, to);
  if (b.length === 0 || tableIds.length === 0) return [];
  const rows = await tx.rows<{ owner_id: string; table_id: string; bucket: string | number }>(
    `SELECT owner_id, table_id, bucket FROM rest_table_claims WHERE user_id = $1 AND table_id = ANY($2::text[]) AND bucket >= $3 AND bucket <= $4 AND owner_kind = 'reservation' AND NOT (owner_id = ANY($5::text[]))`,
    [dataId, tableIds, b[0], b[b.length - 1], except]
  );
  return rows.map((r) => ({ ...r, bucket: Number(r.bucket) }));
}

export interface TableRow {
  id: string;
  area_id: string | null;
  name: string;
  seats: number;
  min_party: number;
  online: boolean;
  active: boolean;
  status: string;
  tab_id: string | null;
  status_at: string | Date | null;
  sort: number;
}

export async function listTables(dataId: string): Promise<TableRow[]> {
  const rows = await query<TableRow>(`SELECT id, area_id, name, seats, min_party, online, active, status, tab_id, status_at, sort FROM rest_tables WHERE user_id = $1 AND active = TRUE ORDER BY sort ASC, name ASC LIMIT 1000`, [dataId]);
  return rows.map((r) => ({ ...r, seats: Number(r.seats), min_party: Number(r.min_party) }));
}

/** Everything a party can sit at: active tables plus joined sets whose tables are all active. */
export async function listSeatings(dataId: string): Promise<Seating[]> {
  const tables = await listTables(dataId);
  const ids = new Set(tables.map((t) => t.id));
  const combos = await query<{ table_ids: string; seats: number; min_party: number; online: boolean }>(`SELECT table_ids, seats, min_party, online FROM rest_combos WHERE user_id = $1 AND active = TRUE LIMIT 500`, [dataId]);
  return [
    ...tables.map((t): Seating => ({ table_ids: [t.id], seats: t.seats, min_party: t.min_party, online: t.online === true })),
    ...combos.map((c): Seating => ({ table_ids: parseList(c.table_ids), seats: Number(c.seats), min_party: Number(c.min_party), online: c.online === true })).filter((c) => c.table_ids.every((id) => ids.has(id))),
  ];
}

/** Buckets already claimed, by table, for a period. */
export async function claimedMap(dataId: string, from: Date, to: Date): Promise<Map<string, Set<number>>> {
  const rows = await query<{ table_id: string; bucket: string | number }>(`SELECT table_id, bucket FROM rest_table_claims WHERE user_id = $1 AND bucket >= $2 AND bucket <= $3`, [dataId, Math.floor(from.getTime() / BUCKET_MS), Math.ceil(to.getTime() / BUCKET_MS)]);
  const out = new Map<string, Set<number>>();
  for (const r of rows) {
    const s = out.get(r.table_id);
    if (s) s.add(Number(r.bucket));
    else out.set(r.table_id, new Set([Number(r.bucket)]));
  }
  return out;
}

/** Take tables for a tab: free ones only, all or nothing. The conditional update is the second guard against double seating. */
export async function occupyTables(tx: Tx, dataId: string, tableIds: readonly string[], tabId: string, status = "seated"): Promise<void> {
  const ids = [...new Set(tableIds)].sort();
  const rows = await tx.rows<{ id: string }>(`UPDATE rest_tables SET status = $4, tab_id = $3, status_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = ANY($2::text[]) AND active = TRUE AND tab_id IS NULL AND status = 'free' RETURNING id`, [dataId, ids, tabId, status]);
  if (rows.length < ids.length) throw new RestaurantError(409, "table_in_use", ids.length > 1 ? "One of those tables is not free" : "That table is not free");
}

export async function vacateTables(tx: Tx, dataId: string, tabId: string, status: "cleaning" | "free", tableIds?: readonly string[]): Promise<void> {
  await tx.rows(`UPDATE rest_tables SET status = $3, tab_id = NULL, status_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND tab_id = $2${tableIds ? " AND id = ANY($4::text[])" : ""}`, tableIds ? [dataId, tabId, status, tableIds] : [dataId, tabId, status]);
}

export async function setTableStage(tx: Tx, dataId: string, tabId: string, status: "seated" | "ordered" | "bill"): Promise<void> {
  await tx.rows(`UPDATE rest_tables SET status = $3, status_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND tab_id = $2 AND status <> $3`, [dataId, tabId, status]);
}

/** Cleaning done. Only a table without a tab can become free. */
export async function markClean(dataId: string, tableId: string): Promise<void> {
  const rows = await query<{ id: string }>(`UPDATE rest_tables SET status = 'free', status_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND tab_id IS NULL RETURNING id`, [tableId, dataId]);
  if (rows.length === 0) throw new RestaurantError(409, "table_in_use", "This table still has an open tab");
}

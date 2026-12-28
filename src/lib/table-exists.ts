import { query } from "@/lib/dsql";
import { listPublicTablesVia, tableExistsVia, type CatalogQuery } from "@/lib/db/catalog";

/**
 * Cheap, memoised "does this table exist" probe. Several Phase 3 lanes ship
 * tables independently (products, expenses, time_entries, tickets…), so
 * cross-lane code guards on presence instead of failing with a relation error.
 *
 * One query lists every table and answers all names from it; callers arriving
 * while it runs share it. A "yes" is trusted for a minute. A "no" is trusted
 * for a few seconds only, so a table created by a migration is seen without a
 * restart.
 */
const TTL_MS = 60_000;
const MISS_TTL_MS = 5_000;

let snapshot: { names: Set<string>; at: number } | null = null;
let loading: Promise<Set<string> | null> | null = null;
/** Only used when the catalog cannot be listed: answers asked one name at a time. */
const single = new Map<string, { ok: boolean; at: number }>();

const run: CatalogQuery = (sql, params) => query(sql, params ?? []);
const fresh = (ok: boolean, at: number) => Date.now() - at < (ok ? TTL_MS : MISS_TTL_MS);

function loadSnapshot(): Promise<Set<string> | null> {
  if (loading) return loading;
  const p: Promise<Set<string> | null> = listPublicTablesVia(run).then((names) => {
    // A reset while this was running means its answer is no longer wanted.
    if (loading === p) {
      snapshot = names ? { names, at: Date.now() } : null;
      loading = null;
    }
    return names;
  });
  loading = p;
  return p;
}

export async function tableExists(name: string): Promise<boolean> {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) return false;
  if (snapshot) {
    const ok = snapshot.names.has(name);
    if (fresh(ok, snapshot.at)) return ok;
  }
  const hit = single.get(name);
  if (hit && fresh(hit.ok, hit.at)) return hit.ok;

  const names = await loadSnapshot();
  if (names) return names.has(name);
  const ok = await tableExistsVia(run, name);
  single.set(name, { ok, at: Date.now() });
  return ok;
}

/** Test hook. */
export function resetTableExistsCache(): void {
  snapshot = null;
  loading = null;
  single.clear();
}

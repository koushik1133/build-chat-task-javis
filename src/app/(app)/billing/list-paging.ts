/** Paging for the quote and invoice lists on /billing: the first screenful, then "Load more". */
export const PAGE_SIZE = 50;
/** The most the list API returns at once (MAX_LIMIT in src/lib/public-api/pagination.ts). */
const MAX_PAGE = 200;

/** How many rows to ask for when reloading, so what was already on screen does not disappear after an action. */
export function reloadLimit(shown: number): number {
  return Math.min(MAX_PAGE, Math.max(PAGE_SIZE, shown));
}

/**
 * Add the next page. A row that was already there (one fetched on its own because a link pointed at it) moves to
 * its place in the new page and is not shown twice.
 */
export function appendPage<T extends { id: string }>(shown: T[], next: T[]): T[] {
  const incoming = new Set(next.map((x) => x.id));
  return [...shown.filter((x) => !incoming.has(x.id)), ...next];
}

/** Which row a link points at: /billing?quote=<id> (search) or /billing?invoice=<id> (search, Home, orders). */
export function linkedRow(search: string): { kind: "quote" | "invoice"; id: string } | null {
  const sp = new URLSearchParams(search);
  for (const kind of ["invoice", "quote"] as const) {
    const id = sp.get(kind);
    if (id) return { kind, id };
  }
  return null;
}

/** A link to one row must find it however old it is: when the first page lacks it, it is asked for by itself. */
export async function withLinked<T extends { id: string }>(rows: T[], id: string | null, fetchOne: (id: string) => Promise<T>): Promise<T[]> {
  if (!id || rows.some((x) => x.id === id)) return rows;
  try {
    return [...rows, await fetchOne(id)];
  } catch {
    return rows; // Deleted since, or not this workspace's: the list is still the list.
  }
}

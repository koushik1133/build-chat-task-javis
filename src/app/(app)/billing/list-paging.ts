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

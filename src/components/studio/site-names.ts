/** What to call each site in a list. Two sites of one business share its name, so they are numbered. Pure. */

export function siteNames(sites: ReadonlyArray<{ id: string; title: string; created_at?: string }>): Map<string, string> {
  const same = (title: string) => title.trim().toLocaleLowerCase();
  // Oldest first, so a number stays with its site when another is made or edited.
  const order = [...sites].sort((a, b) => (Date.parse(a.created_at ?? "") || 0) - (Date.parse(b.created_at ?? "") || 0) || a.id.localeCompare(b.id));
  const titles = new Set(sites.map((s) => same(s.title)));
  const used = new Map<string, number>();
  const out = new Map<string, string>();
  for (const site of order) {
    const key = same(site.title);
    let n = (used.get(key) ?? 0) + 1;
    // A number the owner already typed into another title is skipped.
    while (n > 1 && titles.has(`${key} (${n})`)) n++;
    used.set(key, n);
    out.set(site.id, n > 1 ? `${site.title} (${n})` : site.title);
  }
  return out;
}

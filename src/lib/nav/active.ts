/** The one nav href that best matches the path, so "/agents/swarms" does not also light up "/agents". */
export function activeNavHref(pathname: string, hrefs: readonly string[]): string | null {
  let best: string | null = null;
  for (const href of hrefs) {
    if ((pathname === href || pathname.startsWith(href + "/")) && (best === null || href.length > best.length)) best = href;
  }
  return best;
}

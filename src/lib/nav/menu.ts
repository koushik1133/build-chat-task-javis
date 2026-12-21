import type { Area } from "@/lib/auth/roles";
import type { AppNavGroup, AppNavItem } from "@/lib/app-nav";
import { getBusinessType } from "@/lib/business-type";

/**
 * Which links the sidebar shows, and in what order. Pure.
 *
 * Two independent things happen here:
 *  1. A link whose page the role cannot view is dropped (never shown to someone who would only get "forbidden").
 *  2. With a business type chosen, the tools that type uses lead the menu in a "Your tools" group. With "show all"
 *     off, only that group and Settings are listed and the rest sit behind "Show all tools"; with it on, every other
 *     group follows as before. Nothing is removed for good, and the page you are on always stays listed.
 *
 * No business type (or "Something else") leaves the menu exactly as it was.
 */

export const YOUR_TOOLS_TITLE = "Your tools";
const ALWAYS_LISTED_GROUPS = new Set(["Settings"]);

export interface MenuOptions {
  businessType: string | null | undefined;
  showAll: boolean;
  /** Whether the signed-in role may open an area. Omit to allow everything. */
  can?: (area: Area) => boolean;
  /** The link of the page being viewed, kept visible even when the focused menu would not list it. */
  activeHref?: string | null;
}

export interface BuiltMenu {
  groups: AppNavGroup[];
  /** True when the menu is the short, type-focused one. */
  focused: boolean;
  /** Links not listed because the focused menu is on. Zero when nothing is tucked away. */
  hiddenCount: number;
  /** Show the "show all / show fewer" switch: only when a type has a short menu to switch from. */
  canToggle: boolean;
}

export function buildMenu(groups: ReadonlyArray<AppNavGroup>, opts: MenuOptions): BuiltMenu {
  const allowed = (i: AppNavItem) => !i.area || !opts.can || opts.can(i.area);
  const visible = groups.map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length > 0);

  const type = getBusinessType(opts.businessType);
  const leading = type?.menu ?? [];
  if (!type || leading.length === 0) return { groups: visible, focused: false, hiddenCount: 0, canToggle: false };

  const byHref = new Map<string, AppNavItem>();
  for (const g of visible) for (const i of g.items) if (!byHref.has(i.href)) byHref.set(i.href, i);

  const yours: AppNavItem[] = leading.map((h) => byHref.get(h)).filter((i): i is AppNavItem => Boolean(i));
  const yourHrefs = new Set(yours.map((i) => i.href));
  const rest = visible
    .map((g) => ({ ...g, items: g.items.filter((i) => !yourHrefs.has(i.href)) }))
    .filter((g) => g.items.length > 0);

  if (opts.showAll) {
    return { groups: yours.length ? [{ title: YOUR_TOOLS_TITLE, items: yours }, ...rest] : rest, focused: false, hiddenCount: 0, canToggle: true };
  }

  // Focused: the type's tools, the page you are on, and Settings.
  const active = opts.activeHref ? byHref.get(opts.activeHref) : undefined;
  const shown = [...yours];
  if (active && !yourHrefs.has(active.href) && !visible.some((g) => ALWAYS_LISTED_GROUPS.has(g.title) && g.items.some((i) => i.href === active.href))) shown.push(active);
  const shownHrefs = new Set(shown.map((i) => i.href));
  const settings = rest.filter((g) => ALWAYS_LISTED_GROUPS.has(g.title));
  const hidden = rest.filter((g) => !ALWAYS_LISTED_GROUPS.has(g.title)).reduce((n, g) => n + g.items.filter((i) => !shownHrefs.has(i.href)).length, 0);
  return {
    groups: shown.length ? [{ title: YOUR_TOOLS_TITLE, items: shown }, ...settings] : settings,
    focused: true,
    hiddenCount: hidden,
    canToggle: true,
  };
}

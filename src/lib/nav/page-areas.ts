/**
 * Which part of the workspace a page belongs to, for saying "your role cannot open this page" and for keeping add
 * buttons away from a view-only role. The routes behind each page do the real checking.
 */
import { APP_NAV, NAV_AREA_BY_HREF } from "@/lib/app-nav";
import type { Area } from "@/lib/auth/roles";

/** Pages that need an area although their menu link is not hidden by one, or that have no menu link. */
const PAGE_ONLY: Readonly<Record<string, { area: Area; title: string }>> = {
  "/onboarding": { area: "settings", title: "Set up your workspace" },
  "/settings/integrations": { area: "settings", title: "Connections" },
};

/** The most specific page rule covering this address, or null when anyone may open it. */
export function pageRule(pathname: string): { area: Area; title: string } | null {
  const href = [...Object.keys(NAV_AREA_BY_HREF), ...Object.keys(PAGE_ONLY)]
    .filter((h) => pathname === h || pathname.startsWith(`${h}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (!href) return null;
  return PAGE_ONLY[href] ?? { area: NAV_AREA_BY_HREF[href], title: APP_NAV.find((i) => i.href === href)?.label ?? "This page" };
}

/** Insights is three tools on one page, each reading from its own part of the workspace. */
export const INSIGHT_TABS = [
  { id: "cashflow", label: "Cash flow", area: "reports" },
  { id: "capacity", label: "Capacity", area: "reports" },
  { id: "pricing", label: "Pricing", area: "billing" },
] as const;
export type InsightTab = (typeof INSIGHT_TABS)[number]["id"];

export function insightTabs(can: (area: Area) => boolean): InsightTab[] {
  return INSIGHT_TABS.filter((t) => can(t.area)).map((t) => t.id);
}

import { APP_NAV } from "@/lib/app-nav";
import type { Area } from "@/lib/auth/roles";
import type { MessageKey } from "@/lib/i18n";
import { navKeyFor } from "@/lib/i18n/nav";

/** A navigable app page for search / the command palette. */
export interface SearchPage {
  href: string;
  /** Catalog key when the label is translatable. */
  key: MessageKey | null;
  /** Static English label (fallback). */
  label: string;
  /** Permission area the page belongs to; null = everyone. */
  area: Area | null;
}

/** Longest-prefix map from href to the permission area that gates it. */
const AREA_BY_PREFIX: Array<[string, Area]> = [
  ["/onboarding", "settings"],
  ["/settings/team", "team"],
  ["/settings/business", "settings"],
  ["/settings/audit", "settings"],
  ["/settings/outbox", "settings"],
  ["/settings/api-keys", "settings"],
  ["/settings/branding", "settings"],
  ["/settings/ai", "settings"],
  ["/settings/plan", "settings"],
  ["/settings/integrations", "settings"],
  ["/settings/sso", "settings"],
  ["/agency/clients", "settings"],
  ["/insights", "reports"],
  ["/settings/webhooks", "settings"],
  ["/settings/payments", "settings"],
  ["/settings/snapshots", "settings"],
  ["/settings/developers", "settings"],
  ["/settings/mail", "settings"],
  ["/settings/accounting", "billing"],
  ["/settings/calendar-sync", "settings"],
  ["/settings/chat-apps", "settings"],
  ["/settings/privacy", "settings"],
  // /settings/security is everyone's own account page, so it has no area rule.
  ["/voice", "messaging"],
  ["/marketing", "crm"],
  ["/engagement", "crm"],
  ["/documents", "crm"],
  ["/crm", "crm"],
  ["/leads", "leads"],
  ["/messaging", "messaging"],
  ["/production", "production"],
  ["/tasks", "tasks"],
  ["/social", "social"],
  ["/ads", "ads"],
  ["/build", "sites"],
  ["/agents", "agents"],
  ["/automations", "agents"],
  ["/approvals", "agents"],
  ["/marketplace", "agents"],
  ["/files", "knowledge"],
  ["/kb", "knowledge"],
  ["/knowledge", "knowledge"],
  ["/r", "crm"],
  ["/billing", "billing"],
  ["/procurement", "billing"],
  ["/fundraising", "billing"],
  ["/books", "books"],
  ["/orders", "billing"],
  ["/pos", "pos"],
  ["/restaurant", "pos"],
  ["/events", "billing"],
  ["/inventory", "billing"],
  ["/manufacturing/floor", "production"],
  ["/manufacturing", "billing"],
  ["/assets", "billing"],
  ["/property", "billing"],
  ["/calendar", "calendar"],
  ["/helpdesk", "helpdesk"],
  ["/workforce", "team"],
  ["/recruiting", "team"],
  ["/spend", "billing"],
  ["/learning", "knowledge"],
  ["/projects", "tasks"],
  ["/sales", "crm"],
  ["/analytics", "reports"],
  ["/reports", "reports"],
];

export function areaForHref(href: string): Area | null {
  const clean = href.split(/[?#]/)[0];
  let best: [string, Area] | null = null;
  for (const entry of AREA_BY_PREFIX) {
    const [prefix] = entry;
    if ((clean === prefix || clean.startsWith(prefix + "/")) && (!best || prefix.length > best[0].length)) best = entry;
  }
  return best ? best[1] : null;
}

const EXTRA: Array<{ href: string; label: string }> = [
  { href: "/sales", label: "Sales" },
  { href: "/home", label: "Home" },
  { href: "/inbox", label: "Inbox" },
  { href: "/onboarding", label: "Setup wizard" },
  { href: "/settings/branding", label: "Branding" },
  { href: "/settings/integrations", label: "Connections" },
  { href: "/settings/webhooks", label: "Webhooks" },
  { href: "/settings/payments", label: "Payments" },
  { href: "/settings/snapshots", label: "Snapshots & backup" },
  { href: "/settings/developers", label: "Developers" },
  { href: "/settings/mail", label: "Email Inbox" },
  { href: "/settings/accounting", label: "Accounting" },
  { href: "/settings/calendar-sync", label: "Calendar sync" },
  { href: "/settings/chat-apps", label: "Chat apps" },
  { href: "/settings/privacy", label: "Privacy & data" },
  { href: "/settings/security", label: "Security" },
  { href: "/voice", label: "Voice Campaigns" },
  { href: "/marketing", label: "Marketing" },
  { href: "/documents", label: "Documents" },
  { href: "/helpdesk", label: "Helpdesk" },
  { href: "/knowledge", label: "Knowledge Base" },
  { href: "/r", label: "Records" },
  { href: "/agency/clients", label: "Client Workspaces" },
  { href: "/settings/sso", label: "Company sign-in" },
  { href: "/insights", label: "Insights" },
  { href: "/marketplace", label: "Marketplace" },
  { href: "/workforce", label: "Workforce" },
  { href: "/time-clock", label: "Time clock" },
  { href: "/recruiting", label: "Recruiting" },
  { href: "/people", label: "People" },
  { href: "/procurement", label: "Procurement" },
  { href: "/books", label: "Books" },
  { href: "/projects", label: "Projects" },
  { href: "/orders", label: "Orders & storefront" },
  { href: "/pos", label: "Point of sale" },
  { href: "/restaurant", label: "Restaurant" },
  { href: "/events", label: "Events" },
  { href: "/pos/reports", label: "POS reports" },
  { href: "/memberships", label: "Memberships" },
  { href: "/reputation", label: "Reputation" },
  { href: "/fundraising", label: "Fundraising" },
  { href: "/contracts", label: "Contracts" },
  { href: "/reports", label: "Reports" },
  { href: "/manufacturing", label: "Manufacturing" },
  { href: "/manufacturing/floor", label: "Shop floor" },
  { href: "/assets", label: "Assets" },
  { href: "/spend", label: "Expenses" },
  { href: "/learning", label: "Learning" },
  { href: "/dispatch", label: "Dispatch" },
  { href: "/calendar/classes", label: "Classes & resources" },
];

/** Static list of app routes (sidebar + a few settings pages), deduplicated by href. */
export const SEARCH_PAGES: SearchPage[] = (() => {
  const seen = new Set<string>();
  const out: SearchPage[] = [];
  for (const item of [...APP_NAV.map((n) => ({ href: n.href, label: n.label })), ...EXTRA]) {
    if (seen.has(item.href)) continue;
    seen.add(item.href);
    out.push({ href: item.href, key: navKeyFor(item.href), label: item.label, area: areaForHref(item.href) });
  }
  return out;
})();

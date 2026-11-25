import type { MessageKey } from "@/lib/i18n";

export const PORTAL_TABS = ["overview", "bookings", "invoices", "rental", "orders", "memberships", "payments", "projects", "documents", "files", "support", "messages", "rewards", "privacy"] as const;
export type PortalTabId = (typeof PORTAL_TABS)[number];

/** Catalog keys for the tab labels; resolve with `t()` at render time. */
export const PORTAL_TAB_LABEL_KEYS: Record<PortalTabId, MessageKey> = {
  overview: "public.portal.tabs.overview",
  bookings: "public.portal.tabs.bookings",
  invoices: "public.portal.tabs.invoices",
  rental: "public.portal.tabs.rental",
  orders: "public.portal.tabs.orders",
  memberships: "public.portal.tabs.memberships",
  payments: "public.portal.tabs.payments",
  projects: "public.portal.tabs.projects",
  documents: "public.portal.tabs.documents",
  files: "public.portal.tabs.files",
  support: "public.portal.tabs.support",
  messages: "public.portal.tabs.messages",
  rewards: "public.portal.tabs.rewards",
  privacy: "public.portal.tabs.privacy",
};

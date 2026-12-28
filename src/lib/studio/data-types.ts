/**
 * The shape of the business data a site can show. Client-safe (types and pure helpers only).
 * Everything here is meant to be read by any visitor. Do not add costs, stock counts, customers, bookings,
 * staff contact details or pay, internal notes, or anything a public page of the app does not already show.
 * `url` and `imageUrl` are app paths (`/book/...`) or https addresses.
 */
import type { FeatureId } from "./spec";

export interface Priced {
  name: string;
  description: string | null;
  priceMinor: number | null;
  /** The price with tax added. Left out when the price is what the visitor pays. */
  priceWithTaxMinor?: number;
  currency: string;
}

export interface BusinessData {
  orgSlug: string;
  name: string;
  description: string | null;
  industry: string | null;
  area: string | null;
  /** The workspace's chosen business type (retail, restaurant, salon, fitness, trades, events, other). */
  businessType: string | null;
  locale: string;
  currency: string;
  timezone: string;
  brand: { logoUrl: string | null; faviconUrl: string | null; primary: string | null; accent: string | null };
  contact: { email: string | null; addresses: Array<{ name: string; address: string }> };
  /** When appointments can be booked, per weekday (0 = Sunday). Not necessarily when the doors are open. */
  hours: Array<{ weekday: number; from: string; to: string }>;
  services: Array<Priced & { slug: string; durationMinutes: number; url: string }>;
  classes: Array<{ name: string; startsAt: string; endsAt: string; priceMinor: number | null; priceWithTaxMinor?: number; currency: string; url: string }>;
  menus: Array<{ name: string; sections: Array<{ name: string; items: Array<Priced & { dietary: string[]; allergens: string[] }> }> }>;
  /** True when a dish on a menu has tax that the bill adds on top. */
  menuTaxExtra?: boolean;
  products: Array<Priced & { imageUrl: string | null; url: string; inStock: boolean }>;
  plans: Array<Priced & { slug: string; interval: string; intervalCount: number; benefits: string[]; url: string }>;
  events: Array<{ slug: string; title: string; summary: string | null; startsAt: string; timezone: string; venue: string | null; address: string | null; imageUrl: string | null; url: string }>;
  courses: Array<{ slug: string; title: string; summary: string | null; url: string }>;
  campaigns: Array<{ slug: string; title: string; summary: string | null; goalMinor: number | null; raisedMinor: number; currency: string; imageUrl: string | null; url: string }>;
  charity: { legalName: string | null; registrationNumber: string | null } | null;
  stays: Array<Priced & { city: string | null; imageUrl: string | null; url: string }>;
  homes: Array<Priced & { city: string | null; imageUrl: string | null; url: string }>;
  jobs: Array<{ slug: string; title: string; department: string | null; location: string | null; url: string }>;
  forms: Array<{ slug: string; name: string; url: string }>;
  reviews: { average: number | null; count: number; items: Array<{ author: string; rating: number | null; text: string }> };
  /** Names and job titles only. Never published unless the owner adds a team section. */
  team: Array<{ name: string; role: string | null }>;
  /** The public page for each feature that is switched on and has something to show. */
  links: Partial<Record<FeatureId, string>>;
}

export function emptyBusinessData(over: Partial<BusinessData> = {}): BusinessData {
  return {
    orgSlug: "", name: "My business", description: null, industry: null, area: null, businessType: null,
    locale: "en", currency: "USD", timezone: "UTC",
    brand: { logoUrl: null, faviconUrl: null, primary: null, accent: null },
    contact: { email: null, addresses: [] },
    hours: [], services: [], classes: [], menus: [], products: [], plans: [], events: [], courses: [], campaigns: [], charity: null,
    stays: [], homes: [], jobs: [], forms: [], reviews: { average: null, count: 0, items: [] }, team: [], links: {},
    ...over,
  };
}

const BY_SLUG: Partial<Record<FeatureId, (d: BusinessData) => Array<{ slug: string; url: string }>>> = {
  booking: (d) => d.services,
  join: (d) => d.plans,
  events: (d) => d.events,
  courses: (d) => d.courses,
  give: (d) => d.campaigns,
  form: (d) => d.forms,
};

/** Where a `feature` link goes, or null when the business does not offer it (the renderer then drops the button). */
export function featureHref(data: BusinessData, feature: FeatureId, slug?: string): string | null {
  if (slug) {
    const hit = BY_SLUG[feature]?.(data).find((x) => x.slug === slug);
    if (hit) return hit.url;
  }
  return data.links[feature] ?? null;
}

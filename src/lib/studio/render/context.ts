/** Everything a section renderer needs: safe links, money, dates and the list of CSS blocks it used. Pure. */
import { formatMoney } from "@/lib/i18n/format";
import { featureHref, type BusinessData } from "../data-types";
import { escapeHtml, safeImageSrc, safeUrl } from "../safety";
import type { Link, SiteSpec } from "../spec";

export interface RenderOptions {
  appOrigin: string;
  siteId: string;
  mode: "preview" | "hosted" | "export";
}

export const esc = escapeHtml;

export interface Ctx {
  spec: SiteSpec;
  data: BusinessData;
  opts: RenderOptions;
  /** The app origin, or "" when the given one was not a usable address. */
  origin: string;
  lang: string;
  /** Ids of sections and pages that are actually on the page, so no link points at nothing. */
  sections: Set<string>;
  pages: Set<string>;
  css: Set<string>;
  /** True until the first image is printed: that one loads eagerly, the rest lazily. */
  firstImage: boolean;
}

export function originOf(value: string): string {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "";
  } catch {
    return "";
  }
}

/** An app path (`/book/...`) or an https address, ready for an attribute. Anything else is null. */
export function appUrl(ctx: Ctx, value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.startsWith("/")) {
    if (value.startsWith("//") || value.startsWith("/\\") || !ctx.origin) return null;
    return safeUrl(`${ctx.origin}${value}`);
  }
  return safeUrl(value);
}

export function imageUrl(ctx: Ctx, value: string | null | undefined): string | null {
  const ok = safeImageSrc(value);
  if (!ok) return null;
  return ok.startsWith("/") ? (ctx.origin ? `${ctx.origin}${ok}` : null) : ok;
}

export function img(ctx: Ctx, src: string | null | undefined, alt: string, opts: { w?: number; h?: number; className?: string } = {}): string {
  const url = imageUrl(ctx, src);
  if (!url) return "";
  const eager = ctx.firstImage;
  ctx.firstImage = false;
  return `<img src="${esc(url)}" alt="${esc(alt)}" width="${opts.w ?? 800}" height="${opts.h ?? 600}"${opts.className ? ` class="${opts.className}"` : ""} ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;
}

/** Attributes for a link. The preview frame has no popups, so links that would leave it simply do nothing there. */
export function linkAttrs(ctx: Ctx, href: string): string {
  if (href.startsWith("#")) return `href="${esc(href)}"`;
  if (ctx.opts.mode === "preview") return `href="${esc(href)}" target="_blank" rel="noopener noreferrer"`;
  const own = /^(tel|mailto):/i.test(href) || (ctx.origin !== "" && href.startsWith(`${ctx.origin}/`));
  return `href="${esc(href)}"${own ? "" : ' rel="noopener noreferrer"'}`;
}

export function telHref(phone: string | undefined): string | null {
  const digits = (phone ?? "").replace(/[^0-9+]/g, "");
  return digits.length >= 5 ? `tel:${digits}` : null;
}

/** Where a spec link goes, or null when it goes nowhere (the button is then left out). */
export function linkHref(ctx: Ctx, link: Link): string | null {
  switch (link.kind) {
    case "page":
      return ctx.pages.has(link.page) ? `#p-${link.page}` : null;
    case "section":
      return ctx.sections.has(link.section) ? `#s-${link.section}` : null;
    case "feature":
      return appUrl(ctx, featureHref(ctx.data, link.feature, link.slug));
    case "phone":
      return telHref(ctx.spec.contact.phone);
    case "email":
      return ctx.spec.contact.email ? safeUrl(`mailto:${ctx.spec.contact.email}`) : null;
    case "url":
      return safeUrl(link.url);
  }
}

export function money(ctx: Ctx, minor: number | null | undefined, currency?: string): string {
  if (minor === null || minor === undefined) return "";
  return formatMoney(minor, currency || ctx.spec.meta.currency, ctx.lang, { compactWhole: true });
}

/** The listed price, followed by what it comes to when tax is added on top. */
export function listedPrice(ctx: Ctx, p: { priceMinor: number | null; priceWithTaxMinor?: number; currency: string }, unit = ""): string {
  const base = money(ctx, p.priceMinor, p.currency);
  if (!base) return "";
  const shown = unit ? `${base} ${unit}` : base;
  return p.priceWithTaxMinor ? `${shown} (${money(ctx, p.priceWithTaxMinor, p.currency)} with tax)` : shown;
}

export function intl(ctx: Ctx, iso: string, options: Intl.DateTimeFormatOptions, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  for (const tz of [timeZone, ctx.spec.meta.timezone, "UTC"]) {
    try {
      return new Intl.DateTimeFormat(ctx.lang, { ...options, ...(tz ? { timeZone: tz } : {}) }).format(d);
    } catch {
      /* unknown time zone or locale: try the next */
    }
  }
  return d.toISOString().slice(0, 10);
}

const SUNDAY = Date.UTC(2023, 0, 1);

export function weekday(ctx: Ctx, day: number, style: "short" | "long" = "short"): string {
  return intl(ctx, new Date(SUNDAY + day * 86_400_000).toISOString(), { weekday: style }, "UTC");
}

export function clockTime(ctx: Ctx, hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  return intl(ctx, new Date(SUNDAY + (Number(m[1]) * 60 + Number(m[2])) * 60_000).toISOString(), { hour: "numeric", minute: "2-digit" }, "UTC");
}

export interface HoursRow {
  days: string;
  time: string;
}

/** Appointment times, Monday first, with runs of identical days joined. */
export function hoursRows(ctx: Ctx): HoursRow[] {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const byDay = new Map(ctx.data.hours.map((h) => [h.weekday, `${clockTime(ctx, h.from)} – ${clockTime(ctx, h.to)}`]));
  const runs: Array<{ from: number; to: number; at: number; time: string }> = [];
  order.forEach((day, at) => {
    const time = byDay.get(day);
    if (!time) return;
    const last = runs[runs.length - 1];
    if (last && last.time === time && last.at === at - 1) Object.assign(last, { to: day, at });
    else runs.push({ from: day, to: day, at, time });
  });
  return runs.map((r) => ({ days: r.from === r.to ? weekday(ctx, r.from) : `${weekday(ctx, r.from)} – ${weekday(ctx, r.to)}`, time: r.time }));
}

export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const first = Array.from(words[0] ?? "•")[0] ?? "•";
  const last = words.length > 1 ? Array.from(words[words.length - 1])[0] ?? "" : "";
  return (first + last).toUpperCase();
}

export function addressText(ctx: Ctx): string {
  return ctx.spec.contact.address ?? ctx.data.contact.addresses[0]?.address ?? "";
}

/** The owner's map link, else a map search for the address. */
export function mapHref(ctx: Ctx): string | null {
  const own = safeUrl(ctx.spec.contact.mapUrl);
  if (own) return own;
  const address = addressText(ctx);
  return address ? safeUrl(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address).replace(/'/g, "%27")}`) : null;
}

/**
 * The part of `./rules` that screens import. No zod here, so it stays out of browser bundles; `./rules` re-exports
 * all of it, so server code is unchanged.
 */
import type { ShippingRule, QuoteContext, RuleOption } from "./rules";

export const RULE_KINDS = ["flat", "weight_tiers", "free_over", "carrier_calculated"] as const;
const ALIASES: Record<string, string> = {
  usa: "US", "u.s.": "US", "u.s.a.": "US", "united states": "US", "united states of america": "US", america: "US",
  uk: "GB", "u.k.": "GB", "united kingdom": "GB", "great britain": "GB", england: "GB", britain: "GB",
  india: "IN", canada: "CA", australia: "AU", germany: "DE", france: "FR", spain: "ES", italy: "IT", netherlands: "NL", ireland: "IE", mexico: "MX", japan: "JP", singapore: "SG", "united arab emirates": "AE", uae: "AE",
};
/** Normalise a country name or code to an upper-case key (ISO-2 when we know the name). */
export function normalizeCountry(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return "";
  return ALIASES[s] ?? s.toUpperCase();
}
export function countryMatches(rule: Pick<ShippingRule, "countries">, country: string): boolean {
  if (rule.countries.length === 0) return true;
  const c = normalizeCountry(country);
  return rule.countries.some((x) => normalizeCountry(x) === c);
}
export const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const optDays = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** Price for a weight tier table; null when no tier applies and there is no over-price. */
export function tierPrice(tiers: Array<{ up_to_grams: number; price_minor: number }>, grams: number, over?: number): number | null {
  const sorted = [...tiers].sort((a, b) => a.up_to_grams - b.up_to_grams);
  for (const t of sorted) if (grams <= t.up_to_grams) return t.price_minor;
  return over ?? null;
}
/**
 * Evaluate active rules for a cart. Non-carrier rules resolve to concrete
 * options; carrier_calculated rules resolve to placeholders (`needs_carrier`)
 * that quote.ts replaces with live rates.
 */
export function evaluateRules(rules: readonly ShippingRule[], ctx: QuoteContext): RuleOption[] {
  const out: RuleOption[] = [];
  const ordered = [...rules].filter((r) => r.active).sort((a, b) => a.sort - b.sort);
  for (const r of ordered) {
    if (!countryMatches(r, ctx.country)) continue;
    const c = r.config;
    const base = { id: `rule:${r.id}`, rule_id: r.id, days_min: optDays(c.days_min), days_max: optDays(c.days_max), needs_carrier: false };
    const label = typeof c.label === "string" && c.label ? c.label : r.name;
    if (r.kind === "flat") out.push({ ...base, label, price_minor: Math.max(0, Math.trunc(num(c.price_minor))) });
    else if (r.kind === "weight_tiers") {
      const tiers = Array.isArray(c.tiers) ? (c.tiers as Array<{ up_to_grams: number; price_minor: number }>) : [];
      const p = tierPrice(tiers, ctx.weight_grams, typeof c.over_price_minor === "number" ? c.over_price_minor : undefined);
      if (p !== null) out.push({ ...base, label, price_minor: Math.max(0, Math.trunc(p)) });
    } else if (r.kind === "free_over") {
      if (ctx.subtotal_minor >= num(c.threshold_minor, Number.MAX_SAFE_INTEGER)) out.push({ ...base, label: typeof c.label === "string" && c.label ? c.label : "Free shipping", price_minor: 0 });
    } else if (r.kind === "carrier_calculated") out.push({ ...base, label, price_minor: 0, needs_carrier: true });
  }
  return out;
}

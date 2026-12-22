import type { SiteAddress } from "@/lib/scheduling/pure";

/**
 * The address a customer types on a public home-visit booking page. Public input: only the known fields are kept,
 * control characters and markup brackets are dropped, lengths are capped. A street line and a town or postal code
 * are required, so a job made from the booking is something a technician can drive to.
 */

export type VisitAddressResult = { ok: true; address: SiteAddress } | { ok: false; error: "address_required" | "address_invalid" };

const LIMITS = { line1: 200, line2: 200, city: 120, state: 120, postal_code: 20, country: 60 } as const;

function clean(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  // Control characters, markup brackets and the invisible direction controls that can make an address read differently
  // from what was typed (they would reach the technician's phone).
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f<>\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || null;
}

export function parseVisitAddress(raw: unknown): VisitAddressResult {
  if (raw == null) return { ok: false, error: "address_required" };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "address_invalid" };
  const o = raw as Record<string, unknown>;
  const address: SiteAddress = {};
  for (const k of Object.keys(LIMITS) as Array<keyof typeof LIMITS>) {
    const v = clean(o[k], LIMITS[k]);
    if (v) address[k] = v;
  }
  if (!address.line1 && !address.city && !address.postal_code) return { ok: false, error: "address_required" };
  if (!address.line1 || address.line1.length < 3 || (!address.city && !address.postal_code)) return { ok: false, error: "address_invalid" };
  return { ok: true, address };
}

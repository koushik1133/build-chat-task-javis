import { query } from "@/lib/dsql";
import { openAttachment } from "@/lib/attachments/store";
import { publicTax } from "@/lib/money/public-tax";
import { priceWithTax, type PublicTax } from "@/lib/money/public-tax.shared";
import { listUnits, type UnitDTO } from "./store";
import { ymd } from "./pure";

/** What anonymous visitors may see: never the street number of an occupied home, the tenant, or check-in instructions. */

export interface PublicUnit {
  slug: string;
  name: string;
  property_name: string;
  city: string | null;
  kind: string;
  bedrooms: number;
  bathrooms: number;
  size_sqm: number | null;
  max_guests: number;
  amenities: string[];
  description: string | null;
  currency: string;
  rent_minor: number;
  deposit_minor: number;
  available_from: string | null;
  nightly_minor: number;
  /** A night with tax added; null when the nightly price is what the guest pays. */
  nightly_with_tax_minor: number | null;
  cleaning_minor: number;
  min_nights: number;
  max_nights: number;
  cancellation_policy: string;
  checkin_time: string;
  checkout_time: string;
  photos: string[];
}

async function photosFor(dataId: string, units: readonly UnitDTO[]): Promise<Map<string, string[]>> {
  if (units.length === 0) return new Map();
  const rows = await query<{ id: string; entity_id: string }>(
    `SELECT id, entity_id FROM attachments WHERE user_id = $1 AND deleted_at IS NULL AND visibility = 'portal' AND content_type LIKE 'image/%' AND ((entity_kind = 'property_unit' AND entity_id = ANY($2::text[])) OR (entity_kind = 'property' AND entity_id = ANY($3::text[]))) ORDER BY entity_kind DESC, created_at ASC LIMIT 500`,
    [dataId, units.map((u) => u.id), units.map((u) => u.property_id)]
  ).catch(() => []);
  return new Map(units.map((u) => [u.id, rows.filter((r) => r.entity_id === u.id || r.entity_id === u.property_id).slice(0, 12).map((r) => `/api/property/photo/${r.id}`)]));
}

/** One night for one guest with everything added to it: tax and the visitor levy. Null when nothing is added. */
function nightWithAll(nightly: number, tax: PublicTax | null | undefined, levy: number): number | null {
  if (nightly <= 0) return null;
  const total = (priceWithTax(nightly, tax) ?? nightly) + Math.max(0, levy);
  return total > nightly ? total : null;
}

async function toPublic(dataId: string, units: UnitDTO[]): Promise<PublicUnit[]> {
  const [photos, cities] = await Promise.all([
    photosFor(dataId, units),
    units.length ? query<{ id: string; address: string | null }>(`SELECT id, address FROM prop_properties WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, units.map((u) => u.property_id)]) : Promise.resolve([]),
  ]);
  const city = (pid: string): string | null => {
    try {
      const a = JSON.parse(cities.find((c) => c.id === pid)?.address ?? "{}") as { city?: unknown };
      return typeof a.city === "string" && a.city ? a.city : null;
    } catch {
      return null;
    }
  };
  const taxes = new Map<number, PublicTax | null>();
  for (const bp of new Set(units.filter((u) => u.stays_enabled && u.nightly_minor > 0).map((u) => u.stay_tax_bp))) taxes.set(bp, await publicTax(dataId, { tax_rate_bp: bp }));
  return units.map((u) => ({
    slug: u.slug, name: u.name, property_name: u.property_name, city: city(u.property_id), kind: u.kind, bedrooms: u.bedrooms, bathrooms: u.bathrooms, size_sqm: u.size_sqm, max_guests: u.max_guests, amenities: u.amenities, description: u.description, currency: u.currency,
    rent_minor: u.rent_minor, deposit_minor: u.deposit_minor, available_from: u.available_from, nightly_minor: u.nightly_minor, nightly_with_tax_minor: nightWithAll(u.nightly_minor, taxes.get(u.stay_tax_bp), u.guest_levy_minor), cleaning_minor: u.cleaning_minor, min_nights: u.min_nights, max_nights: u.max_nights, cancellation_policy: u.cancellation_policy, checkin_time: u.checkin_time, checkout_time: u.checkout_time, photos: photos.get(u.id) ?? [],
  }));
}

export async function listVacancies(dataId: string): Promise<PublicUnit[]> {
  const units = (await listUnits(dataId, { limit: 500 })).filter((u) => u.listed && u.rent_minor > 0);
  const today = ymd(new Date());
  return (await toPublic(dataId, units)).sort((a, b) => (a.available_from ?? today).localeCompare(b.available_from ?? today));
}
export async function listStayUnits(dataId: string): Promise<PublicUnit[]> {
  return toPublic(dataId, (await listUnits(dataId, { limit: 500 })).filter((u) => u.stays_enabled && u.nightly_minor > 0));
}
export async function publicUnit(dataId: string, u: UnitDTO): Promise<PublicUnit> {
  return (await toPublic(dataId, [u]))[0];
}

/** One published photo. Only images marked for customers, on a unit or property that is listed or bookable. */
export async function publicPhoto(id: string): Promise<{ contentType: string; url: string | null; bytes: Buffer | null } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await query<{ user_id: string; content_type: string }>(
    `SELECT a.user_id, a.content_type FROM attachments a JOIN prop_units u ON u.user_id = a.user_id AND ((a.entity_kind = 'property_unit' AND u.id = a.entity_id) OR (a.entity_kind = 'property' AND u.property_id = a.entity_id))
      WHERE a.id = $1 AND a.deleted_at IS NULL AND a.visibility = 'portal' AND a.content_type IN ('image/png', 'image/jpeg', 'image/webp') AND u.status = 'active' AND (u.listed = TRUE OR u.stays_enabled = TRUE) LIMIT 1`,
    [id]
  );
  if (!r[0]) return null;
  const o = await openAttachment(r[0].user_id, id);
  return o ? { contentType: r[0].content_type, url: o.url, bytes: o.bytes } : null;
}

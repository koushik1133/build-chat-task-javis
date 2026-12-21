import { createHash, randomBytes, randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { appOrigin } from "@/lib/share-tokens";
import { isUniqueViolation, notFound, PropertyError } from "./errors";
import { RESERVED_SLUGS, slugify, type CancellationPolicy, type LengthRule, type OwnerInput, type OwnerPatch, type OwnershipInput, type PropertyInput, type PropertyPatch, type UnitInput, type UnitPatch } from "./pure";
import { resolveCurrency } from "@/lib/money/workspace-currency";

/** Portfolio: properties, units, owners and ownership shares. Every query is keyed by the org data id. */

export type Ts = string | Date;
export const iso = (v: Ts): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
export const isoOrNull = (v: Ts | null | undefined): string | null => (v ? iso(v) : null);

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const v: unknown = JSON.parse(raw);
    return v === null || typeof v !== typeof fallback || Array.isArray(v) !== Array.isArray(fallback) ? fallback : (v as T);
  } catch {
    return fallback;
  }
}

/** `SET` clause for a partial update. Column names come from code, never from the request. */
export function setClause(values: Record<string, unknown>, startAt: number): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const sets: string[] = [];
  for (const [col, v] of Object.entries(values)) {
    if (v === undefined) continue;
    params.push(v);
    sets.push(`${col} = $${startAt + params.length - 1}`);
  }
  return { sql: sets.join(", "), params };
}

export async function resolveOrg(slug: string): Promise<{ dataId: string; name: string; slug: string } | null> {
  if (!slug || slug.length > 80 || !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) return null;
  const r = await queryOne<{ owner_user_id: string; name: string; slug: string }>(`SELECT owner_user_id, name, slug FROM organizations WHERE slug = $1`, [slug.toLowerCase()]).catch(() => null);
  return r ? { dataId: r.owner_user_id, name: r.name, slug: r.slug } : null;
}

export async function orgFor(dataId: string): Promise<{ name: string; slug: string } | null> {
  return queryOne<{ name: string; slug: string }>(`SELECT name, slug FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]).catch(() => null);
}

export async function assertContact(dataId: string, id: string): Promise<{ id: string; full_name: string; email: string | null; phone: string | null }> {
  const c = await queryOne<{ id: string; full_name: string; email: string | null; phone: string | null }>(`SELECT id, full_name, email, phone FROM crm_contacts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, dataId]);
  if (!c) throw notFound("Contact");
  return c;
}

export async function assertStaff(dataId: string, id: string): Promise<void> {
  if (!(await queryOne(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, id]))) throw notFound("Team member");
}

/** Match by email (case-insensitive) or create a CRM contact. */
export async function matchOrCreateContact(dataId: string, input: { name: string; email: string; phone?: string | null; tag: string }): Promise<string> {
  return (await intakeContact(dataId, input)).id;
}

/** `created` false: someone typed an address we already know, which proves nothing about who they are. */
export async function intakeContact(dataId: string, input: { name: string; email: string; phone?: string | null; tag: string }): Promise<{ id: string; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  const existing = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, email]);
  if (existing) return { id: existing.id, created: false };
  const id = randomUUID();
  await query(
    `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact) VALUES ($1, $2, 'general', $3, $4, $5, $6, 'customer', NULL, NOW())`,
    [id, dataId, input.name.trim().slice(0, 200), email, input.phone?.trim() || null, JSON.stringify([input.tag])]
  );
  void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "property" } });
  return { id, created: true };
}

/* ─── properties ────────────────────────────────────────────────────────── */

export interface PropertyDTO {
  id: string;
  name: string;
  kind: string;
  address: Record<string, string | null> | null;
  description: string | null;
  amenities: string[];
  currency: string;
  timezone: string;
  mgmt_fee_bp: number;
  maintenance_limit_minor: number;
  status: string;
  units: number;
  created_at: string;
  updated_at: string;
}
interface PropertyRow {
  id: string; name: string; kind: string; address: string | null; description: string | null; amenities: string | null; currency: string; timezone: string;
  mgmt_fee_bp: number; maintenance_limit_minor: string; status: string; units?: string | null; created_at: Ts; updated_at: Ts;
}
const P_COLS = `p.id, p.name, p.kind, p.address, p.description, p.amenities, p.currency, p.timezone, p.mgmt_fee_bp, p.maintenance_limit_minor, p.status, p.created_at, p.updated_at`;
const P_SELECT = `SELECT ${P_COLS}, (SELECT COUNT(*) FROM prop_units u WHERE u.user_id = p.user_id AND u.property_id = p.id AND u.status = 'active') AS units FROM prop_properties p`;

function toProperty(r: PropertyRow): PropertyDTO {
  return {
    id: r.id, name: r.name, kind: r.kind, address: r.address ? parseJson<Record<string, string | null>>(r.address, {}) : null, description: r.description, amenities: parseJson<string[]>(r.amenities, []),
    currency: r.currency, timezone: r.timezone, mgmt_fee_bp: Number(r.mgmt_fee_bp), maintenance_limit_minor: Number(r.maintenance_limit_minor), status: r.status, units: Number(r.units ?? 0),
    created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export async function listProperties(dataId: string, opts: { includeArchived?: boolean; cursor?: Cursor | null; limit?: number } = {}): Promise<PropertyDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${P_SELECT} WHERE p.user_id = $1${opts.includeArchived ? "" : " AND p.status = 'active'"}`;
  sql += keysetClause(opts.cursor ?? null, params, { alias: "p." });
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<PropertyRow>(`${sql} ORDER BY ${keysetOrder("p.")} LIMIT $${params.length}`, params)).map(toProperty);
}

export async function getProperty(dataId: string, id: string): Promise<PropertyDTO | null> {
  const r = await queryOne<PropertyRow>(`${P_SELECT} WHERE p.user_id = $1 AND p.id = $2`, [dataId, id]);
  return r ? toProperty(r) : null;
}

export async function requireProperty(dataId: string, id: string): Promise<PropertyDTO> {
  const p = await getProperty(dataId, id);
  if (!p) throw notFound("Property");
  return p;
}

export async function createProperty(dataId: string, input: z.infer<typeof PropertyInput>, actor: string | null): Promise<PropertyDTO> {
  const id = randomUUID();
  const currency = await resolveCurrency(dataId, input.currency);
  await query(
    `INSERT INTO prop_properties (id, user_id, name, kind, address, description, amenities, currency, timezone, mgmt_fee_bp, maintenance_limit_minor, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, dataId, input.name, input.kind ?? "residential", input.address ? JSON.stringify(input.address) : null, input.description ?? null, JSON.stringify(input.amenities ?? []), currency, input.timezone ?? "UTC", input.mgmt_fee_bp ?? 0, input.maintenance_limit_minor ?? 0, actor]
  );
  return requireProperty(dataId, id);
}

export async function updateProperty(dataId: string, id: string, patch: z.infer<typeof PropertyPatch>): Promise<PropertyDTO> {
  await requireProperty(dataId, id);
  if (patch.status === "archived") {
    const live = await queryOne(`SELECT id FROM prop_leases WHERE user_id = $1 AND property_id = $2 AND status IN ('out_for_signature', 'signed', 'active', 'notice') LIMIT 1`, [dataId, id]);
    if (live) throw new PropertyError("has_leases", "End this property's leases before archiving it", 409);
  }
  const set = setClause({ ...patch, address: patch.address === undefined ? undefined : patch.address ? JSON.stringify(patch.address) : null, amenities: patch.amenities ? JSON.stringify(patch.amenities) : undefined }, 3);
  await query(`UPDATE prop_properties SET ${set.sql ? `${set.sql}, ` : ""}updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, ...set.params]);
  return requireProperty(dataId, id);
}

/* ─── units ─────────────────────────────────────────────────────────────── */

export interface UnitDTO {
  id: string;
  property_id: string;
  property_name: string;
  name: string;
  slug: string;
  kind: string;
  bedrooms: number;
  bathrooms: number;
  size_sqm: number | null;
  max_guests: number;
  amenities: string[];
  description: string | null;
  currency: string;
  timezone: string;
  rent_minor: number;
  deposit_minor: number;
  listed: boolean;
  available_from: string | null;
  stays_enabled: boolean;
  nightly_minor: number;
  weekend_minor: number;
  cleaning_minor: number;
  stay_tax_bp: number;
  guest_levy_minor: number;
  min_nights: number;
  max_nights: number;
  length_rules: LengthRule[];
  cancellation_policy: CancellationPolicy;
  checkin_time: string;
  checkout_time: string;
  checkin_instructions: string | null;
  has_ics_link: boolean;
  status: string;
  /** Who lives there now (active or notice lease). */
  lease_id: string | null;
  tenant_name: string | null;
  created_at: string;
  updated_at: string;
}
interface UnitRow {
  id: string; property_id: string; property_name: string; timezone: string; name: string; slug: string; kind: string; bedrooms: number; bathrooms: number; size_sqm: number | null; max_guests: number; amenities: string | null;
  description: string | null; currency: string; rent_minor: string; deposit_minor: string; listed: boolean; available_from: string | null; stays_enabled: boolean; nightly_minor: string; weekend_minor: string; cleaning_minor: string;
  stay_tax_bp: number; guest_levy_minor: string; min_nights: number; max_nights: number; length_rules: string | null; cancellation_policy: string; checkin_time: string; checkout_time: string; checkin_instructions: string | null;
  ics_token_hash: string | null; status: string; lease_id: string | null; tenant_name: string | null; created_at: Ts; updated_at: Ts;
}
const U_SELECT = `SELECT u.id, u.property_id, p.name AS property_name, p.timezone, u.name, u.slug, u.kind, u.bedrooms, u.bathrooms, u.size_sqm, u.max_guests, u.amenities, u.description, u.currency, u.rent_minor, u.deposit_minor,
  u.listed, u.available_from::text AS available_from, u.stays_enabled, u.nightly_minor, u.weekend_minor, u.cleaning_minor, u.stay_tax_bp, u.guest_levy_minor, u.min_nights, u.max_nights, u.length_rules, u.cancellation_policy,
  u.checkin_time, u.checkout_time, u.checkin_instructions, u.ics_token_hash, u.status, u.created_at, u.updated_at, l.id AS lease_id, c.full_name AS tenant_name
  FROM prop_units u JOIN prop_properties p ON p.id = u.property_id AND p.user_id = u.user_id
  LEFT JOIN prop_leases l ON l.user_id = u.user_id AND l.unit_id = u.id AND l.status IN ('active', 'notice') AND l.start_date <= CURRENT_DATE AND (l.end_date IS NULL OR l.end_date >= CURRENT_DATE)
  LEFT JOIN crm_contacts c ON c.id = l.contact_id AND c.user_id = u.user_id`;

function toUnit(r: UnitRow): UnitDTO {
  return {
    id: r.id, property_id: r.property_id, property_name: r.property_name, timezone: r.timezone, name: r.name, slug: r.slug, kind: r.kind, bedrooms: Number(r.bedrooms), bathrooms: Number(r.bathrooms), size_sqm: r.size_sqm === null ? null : Number(r.size_sqm),
    max_guests: Number(r.max_guests), amenities: parseJson<string[]>(r.amenities, []), description: r.description, currency: r.currency, rent_minor: Number(r.rent_minor), deposit_minor: Number(r.deposit_minor), listed: r.listed === true,
    available_from: r.available_from, stays_enabled: r.stays_enabled === true, nightly_minor: Number(r.nightly_minor), weekend_minor: Number(r.weekend_minor), cleaning_minor: Number(r.cleaning_minor), stay_tax_bp: Number(r.stay_tax_bp),
    guest_levy_minor: Number(r.guest_levy_minor), min_nights: Number(r.min_nights), max_nights: Number(r.max_nights), length_rules: parseJson<LengthRule[]>(r.length_rules, []), cancellation_policy: r.cancellation_policy as CancellationPolicy,
    checkin_time: r.checkin_time, checkout_time: r.checkout_time, checkin_instructions: r.checkin_instructions, has_ics_link: Boolean(r.ics_token_hash), status: r.status, lease_id: r.lease_id, tenant_name: r.tenant_name,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at),
  };
}

export async function listUnits(dataId: string, opts: { propertyId?: string | null; includeArchived?: boolean; cursor?: Cursor | null; limit?: number } = {}): Promise<UnitDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${U_SELECT} WHERE u.user_id = $1${opts.includeArchived ? "" : " AND u.status = 'active' AND p.status = 'active'"}`;
  if (opts.propertyId) {
    params.push(opts.propertyId);
    sql += ` AND u.property_id = $${params.length}`;
  }
  sql += keysetClause(opts.cursor ?? null, params, { alias: "u." });
  params.push(Math.min(Math.max(opts.limit ?? 300, 1), 1000));
  return (await query<UnitRow>(`${sql} ORDER BY ${keysetOrder("u.")} LIMIT $${params.length}`, params)).map(toUnit);
}

export async function getUnit(dataId: string, id: string): Promise<UnitDTO | null> {
  const r = await queryOne<UnitRow>(`${U_SELECT} WHERE u.user_id = $1 AND u.id = $2 LIMIT 1`, [dataId, id]);
  return r ? toUnit(r) : null;
}
export async function getUnitBySlug(dataId: string, slug: string): Promise<UnitDTO | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) return null;
  const r = await queryOne<UnitRow>(`${U_SELECT} WHERE u.user_id = $1 AND u.slug = $2 AND u.status = 'active' AND p.status = 'active' LIMIT 1`, [dataId, slug]);
  return r ? toUnit(r) : null;
}
export async function requireUnit(dataId: string, id: string): Promise<UnitDTO> {
  const u = await getUnit(dataId, id);
  if (!u) throw notFound("Unit");
  return u;
}

export async function createUnit(dataId: string, input: z.infer<typeof UnitInput>): Promise<UnitDTO> {
  const p = await requireProperty(dataId, input.property_id);
  const base = slugify(`${p.name} ${input.name}`);
  const id = randomUUID();
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 && !RESERVED_SLUGS.has(base) ? base : `${base.slice(0, 55)}-${i + 2}`;
    try {
      await query(
        `INSERT INTO prop_units (id, user_id, property_id, name, slug, kind, bedrooms, bathrooms, size_sqm, max_guests, amenities, description, currency, rent_minor, deposit_minor, listed, available_from, stays_enabled, nightly_minor,
           weekend_minor, cleaning_minor, stay_tax_bp, guest_levy_minor, min_nights, max_nights, length_rules, cancellation_policy, checkin_time, checkout_time, checkin_instructions)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30)`,
        [
          id, dataId, p.id, input.name, slug, input.kind ?? "apartment", input.bedrooms ?? 0, input.bathrooms ?? 0, input.size_sqm ?? null, input.max_guests ?? 2, JSON.stringify(input.amenities ?? []), input.description ?? null, p.currency,
          input.rent_minor ?? 0, input.deposit_minor ?? 0, input.listed ?? false, input.available_from ?? null, input.stays_enabled ?? false, input.nightly_minor ?? 0, input.weekend_minor ?? 0, input.cleaning_minor ?? 0, input.stay_tax_bp ?? 0,
          input.guest_levy_minor ?? 0, input.min_nights ?? 1, input.max_nights ?? 30, JSON.stringify(input.length_rules ?? []), input.cancellation_policy ?? "moderate", input.checkin_time ?? "15:00", input.checkout_time ?? "11:00", input.checkin_instructions ?? null,
        ]
      );
      return requireUnit(dataId, id);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new PropertyError("slug_taken", "Choose a different unit name", 409);
}

export async function updateUnit(dataId: string, id: string, patch: z.infer<typeof UnitPatch>): Promise<UnitDTO> {
  const u = await requireUnit(dataId, id);
  if (patch.status === "archived") {
    const live = await queryOne(`SELECT id FROM prop_leases WHERE user_id = $1 AND unit_id = $2 AND status IN ('out_for_signature', 'signed', 'active', 'notice') LIMIT 1`, [dataId, id]);
    const stay = await queryOne(`SELECT id FROM prop_stays WHERE user_id = $1 AND unit_id = $2 AND status IN ('held', 'confirmed', 'checked_in') LIMIT 1`, [dataId, id]);
    if (live || stay) throw new PropertyError("in_use", "This unit has a lease or upcoming stays", 409);
  }
  const min = patch.min_nights ?? u.min_nights;
  const max = patch.max_nights ?? u.max_nights;
  if (min > max) throw new PropertyError("invalid", "Minimum nights cannot be more than maximum nights");
  const set = setClause({ ...patch, amenities: patch.amenities ? JSON.stringify(patch.amenities) : undefined, length_rules: patch.length_rules ? JSON.stringify(patch.length_rules) : undefined }, 3);
  await query(`UPDATE prop_units SET ${set.sql ? `${set.sql}, ` : ""}updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, ...set.params]);
  return requireUnit(dataId, id);
}

/** New calendar export link for a unit. The token is shown once; only its hash is stored, and the previous link stops working. */
export async function rotateIcsLink(dataId: string, unitId: string): Promise<string> {
  await requireUnit(dataId, unitId);
  const token = randomBytes(24).toString("base64url");
  await query(`UPDATE prop_units SET ics_token_hash = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [unitId, dataId, createHash("sha256").update(token).digest("hex")]);
  return `${appOrigin()}/api/property/ics/${token}`;
}

/* ─── owners ────────────────────────────────────────────────────────────── */

export interface OwnerDTO {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  contact_id: string | null;
  archived: boolean;
  properties: Array<{ property_id: string; name: string; share_bp: number }>;
  created_at: string;
}
interface OwnerRow { id: string; name: string; email: string | null; phone: string | null; notes: string | null; contact_id: string | null; archived_at: Ts | null; created_at: Ts }
const O_COLS = `id, name, email, phone, notes, contact_id, archived_at, created_at`;

export async function listOwners(dataId: string): Promise<OwnerDTO[]> {
  const [rows, shares] = await Promise.all([
    query<OwnerRow>(`SELECT ${O_COLS} FROM prop_owners WHERE user_id = $1 ORDER BY name ASC LIMIT 500`, [dataId]),
    query<{ owner_id: string; property_id: string; name: string; share_bp: number }>(`SELECT s.owner_id, s.property_id, p.name, s.share_bp FROM prop_ownerships s JOIN prop_properties p ON p.id = s.property_id AND p.user_id = s.user_id WHERE s.user_id = $1 ORDER BY p.name ASC LIMIT 5000`, [dataId]),
  ]);
  return rows.map((r) => ({
    id: r.id, name: r.name, email: r.email, phone: r.phone, notes: r.notes, contact_id: r.contact_id, archived: Boolean(r.archived_at), created_at: iso(r.created_at),
    properties: shares.filter((s) => s.owner_id === r.id).map((s) => ({ property_id: s.property_id, name: s.name, share_bp: Number(s.share_bp) })),
  }));
}

export async function createOwner(dataId: string, input: z.infer<typeof OwnerInput>): Promise<OwnerDTO> {
  if (input.contact_id) await assertContact(dataId, input.contact_id);
  const id = randomUUID();
  await query(`INSERT INTO prop_owners (id, user_id, contact_id, name, email, phone, notes) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, dataId, input.contact_id ?? null, input.name, input.email ?? null, input.phone ?? null, input.notes ?? null]);
  const out = (await listOwners(dataId)).find((o) => o.id === id);
  if (!out) throw notFound("Owner");
  return out;
}

export async function updateOwner(dataId: string, id: string, patch: z.infer<typeof OwnerPatch>): Promise<OwnerDTO> {
  if (!(await queryOne(`SELECT id FROM prop_owners WHERE id = $1 AND user_id = $2`, [id, dataId]))) throw notFound("Owner");
  if (patch.contact_id) await assertContact(dataId, patch.contact_id);
  const { archived, ...rest } = patch;
  if (archived && (await queryOne(`SELECT id FROM prop_ownerships WHERE user_id = $1 AND owner_id = $2 LIMIT 1`, [dataId, id]))) throw new PropertyError("in_use", "Remove this owner's shares before archiving", 409);
  const set = setClause({ ...rest, archived_at: archived === undefined ? undefined : archived ? new Date().toISOString() : null }, 3);
  await query(`UPDATE prop_owners SET ${set.sql ? `${set.sql}, ` : ""}updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, ...set.params]);
  const out = (await listOwners(dataId)).find((o) => o.id === id);
  if (!out) throw notFound("Owner");
  return out;
}

export async function listOwnership(dataId: string, propertyId: string): Promise<Array<{ owner_id: string; name: string; email: string | null; share_bp: number }>> {
  const rows = await query<{ owner_id: string; name: string; email: string | null; share_bp: number }>(
    `SELECT s.owner_id, o.name, o.email, s.share_bp FROM prop_ownerships s JOIN prop_owners o ON o.id = s.owner_id AND o.user_id = s.user_id WHERE s.user_id = $1 AND s.property_id = $2 ORDER BY s.share_bp DESC, o.name ASC`,
    [dataId, propertyId]
  );
  return rows.map((r) => ({ ...r, share_bp: Number(r.share_bp) }));
}

/** Replace the ownership of a property. Bumping the property row first makes two editors take turns, so shares never pass 100%. */
export async function setOwnership(dataId: string, propertyId: string, input: z.infer<typeof OwnershipInput>): Promise<Array<{ owner_id: string; name: string; email: string | null; share_bp: number }>> {
  await requireProperty(dataId, propertyId);
  if (input.owners.length > 0) {
    const found = await query<{ id: string }>(`SELECT id FROM prop_owners WHERE user_id = $1 AND id = ANY($2::text[]) AND archived_at IS NULL`, [dataId, input.owners.map((o) => o.owner_id)]);
    if (found.length !== input.owners.length) throw notFound("Owner");
  }
  await withRetry(() =>
    transaction(async (c) => {
      await c.query(`UPDATE prop_properties SET owners_version = owners_version + 1, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [propertyId, dataId]);
      await c.query(`DELETE FROM prop_ownerships WHERE user_id = $1 AND property_id = $2`, [dataId, propertyId]);
      for (const o of input.owners) await c.query(`INSERT INTO prop_ownerships (id, user_id, property_id, owner_id, share_bp) VALUES ($1,$2,$3,$4,$5)`, [randomUUID(), dataId, propertyId, o.owner_id, o.share_bp]);
    })
  );
  return listOwnership(dataId, propertyId);
}

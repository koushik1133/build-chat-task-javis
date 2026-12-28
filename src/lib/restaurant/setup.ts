import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { hashPin, PIN_RE } from "@/lib/pos/pins";
import { appOrigin, issueShareToken, revokeShareTokens } from "@/lib/share-tokens";
import { allOwned, iso, parseList, RestaurantError } from "./db";
import { ALLERGENS, BUCKET_MS, DIETARY, MAX_COURSE, type ModifierOption } from "./pure";

/** Setup records (menus, floor, stations): one definition per entity, generic create / update / delete. */

type Kind = "text" | "int" | "bool" | "json";
type RefTable = "rest_tables" | "rest_areas" | "rest_stations" | "rest_menus" | "rest_sections" | "rest_modifier_groups" | "products";

interface EntityDef {
  table: string;
  label: string;
  columns: Record<string, Kind>;
  create: z.ZodType;
  patch: z.ZodType;
  refs?: Record<string, RefTable>;
  /** Extra checks on the merged record. */
  check?: (dataId: string, rec: Record<string, unknown>, id: string | null) => Promise<void>;
  beforeDelete?: (dataId: string, id: string) => Promise<void>;
}

const Name = z.string().trim().min(1).max(120);
const Sort = z.number().int().min(0).max(100_000);
const Id = z.string().min(1).max(100);
const Days = z.array(z.number().int().min(0).max(6)).min(1).max(7);
const Minute = z.number().int().min(0).max(1440);
const Price = z.number().int().min(0).max(1_000_000_000);

const Option = z
  .object({ id: z.string().max(60).optional(), name: z.string().trim().min(1).max(80), price_minor: z.number().int().min(-1_000_000_000).max(1_000_000_000).optional(), product_id: Id.nullable().optional(), sold_out: z.boolean().optional() })
  .strict()
  .transform((o): ModifierOption => ({ id: o.id ?? randomUUID(), name: o.name, price_minor: o.price_minor ?? 0, product_id: o.product_id ?? null, sold_out: o.sold_out === true }));

function entity(table: string, label: string, columns: Record<string, Kind>, required: Record<string, z.ZodType>, optional: Record<string, z.ZodType>, rest: Pick<EntityDef, "refs" | "check" | "beforeDelete"> = {}): EntityDef {
  const opt = Object.fromEntries(Object.entries(optional).map(([k, v]) => [k, v.optional()]));
  const all = Object.fromEntries([...Object.entries(required).map(([k, v]) => [k, v.optional()] as const), ...Object.entries(opt)]);
  return { table, label, columns, create: z.object({ ...required, ...opt }).strict(), patch: z.object(all).strict(), ...rest };
}

async function assertNoOpenTab(dataId: string, tableId: string): Promise<void> {
  const t = await queryOne<{ tab_id: string | null }>(`SELECT tab_id FROM rest_tables WHERE id = $1 AND user_id = $2`, [tableId, dataId]);
  if (t?.tab_id) throw new RestaurantError(409, "table_in_use", "This table has an open tab");
}

async function assertUnused(dataId: string, sql: string, id: string, message: string): Promise<void> {
  if (await queryOne(sql, [dataId, id])) throw new RestaurantError(409, "in_use", message);
}

export const ENTITIES = {
  areas: entity("rest_areas", "Area", { name: "text", sort: "int", active: "bool" }, { name: Name }, { sort: Sort, active: z.boolean() }, {
    beforeDelete: (d, id) => assertUnused(d, `SELECT id FROM rest_tables WHERE user_id = $1 AND area_id = $2 LIMIT 1`, id, "Move or remove the tables in this area first"),
  }),
  tables: entity(
    "rest_tables",
    "Table",
    { name: "text", area_id: "text", seats: "int", min_party: "int", online: "bool", sort: "int", active: "bool" },
    { name: Name, seats: z.number().int().min(1).max(100) },
    { area_id: Id.nullable(), min_party: z.number().int().min(1).max(100), online: z.boolean(), sort: Sort, active: z.boolean() },
    {
      refs: { area_id: "rest_areas" },
      check: async (d, rec, id) => {
        if (Number(rec.min_party ?? 1) > Number(rec.seats)) throw new RestaurantError(400, "invalid_party", "The smallest party cannot be larger than the seats");
        if (id && rec.active === false) await assertNoOpenTab(d, id);
      },
      beforeDelete: async (d, id) => {
        await assertNoOpenTab(d, id);
        await assertUnused(d, `SELECT id FROM rest_table_claims WHERE user_id = $1 AND table_id = $2 AND bucket >= ${Math.floor(Date.now() / BUCKET_MS)} LIMIT 1`, id, "This table has upcoming reservations. Move them first.");
        const combos = await query<{ table_ids: string }>(`SELECT table_ids FROM rest_combos WHERE user_id = $1`, [d]);
        if (combos.some((c) => parseList(c.table_ids).includes(id))) throw new RestaurantError(409, "in_use", "This table is part of a joined table set");
      },
    }
  ),
  combos: entity(
    "rest_combos",
    "Joined tables",
    { name: "text", table_ids: "json", seats: "int", min_party: "int", online: "bool", active: "bool" },
    { name: Name, table_ids: z.array(Id).min(2).max(8), seats: z.number().int().min(1).max(200) },
    { min_party: z.number().int().min(1).max(200), online: z.boolean(), active: z.boolean() },
    {
      refs: { table_ids: "rest_tables" },
      check: async (_d, rec) => {
        const ids = rec.table_ids as string[];
        if (new Set(ids).size !== ids.length) throw new RestaurantError(400, "duplicate_table", "Each table can be used once in a set");
      },
    }
  ),
  stations: entity("rest_stations", "Station", { name: "text", sort: "int", active: "bool" }, { name: Name }, { sort: Sort, active: z.boolean() }, {
    beforeDelete: (d, id) => assertUnused(d, `SELECT id FROM rest_items WHERE user_id = $1 AND station_id = $2 LIMIT 1`, id, "Menu items still use this station"),
  }),
  menus: entity(
    "rest_menus",
    "Menu",
    { name: "text", days: "json", start_min: "int", end_min: "int", qr: "bool", sort: "int", active: "bool" },
    { name: Name },
    { days: Days, start_min: Minute, end_min: Minute, qr: z.boolean(), sort: Sort, active: z.boolean() },
    { beforeDelete: (d, id) => assertUnused(d, `SELECT id FROM rest_sections WHERE user_id = $1 AND menu_id = $2 LIMIT 1`, id, "Remove the sections of this menu first") }
  ),
  sections: entity("rest_sections", "Section", { name: "text", menu_id: "text", sort: "int" }, { name: Name, menu_id: Id }, { sort: Sort }, {
    refs: { menu_id: "rest_menus" },
    beforeDelete: (d, id) => assertUnused(d, `SELECT id FROM rest_items WHERE user_id = $1 AND section_id = $2 LIMIT 1`, id, "Remove the items in this section first"),
  }),
  items: entity(
    "rest_items",
    "Menu item",
    { section_id: "text", product_id: "text", name: "text", description: "text", price_minor: "int", happy_price_minor: "int", station_id: "text", course: "int", allergens: "json", dietary: "json", group_ids: "json", sold_out: "bool", sort: "int", active: "bool" },
    { section_id: Id, product_id: Id, name: Name },
    {
      description: z.string().trim().max(600).nullable(),
      price_minor: Price.nullable(),
      happy_price_minor: Price.nullable(),
      station_id: Id.nullable(),
      course: z.number().int().min(1).max(MAX_COURSE),
      allergens: z.array(z.enum(ALLERGENS)).max(ALLERGENS.length),
      dietary: z.array(z.enum(DIETARY)).max(DIETARY.length),
      group_ids: z.array(Id).max(12),
      sold_out: z.boolean(),
      sort: Sort,
      active: z.boolean(),
    },
    { refs: { section_id: "rest_sections", product_id: "products", station_id: "rest_stations", group_ids: "rest_modifier_groups" } }
  ),
  "modifier-groups": entity(
    "rest_modifier_groups",
    "Options group",
    { name: "text", required: "bool", min_choices: "int", max_choices: "int", options: "json", sort: "int" },
    { name: Name, options: z.array(Option).min(1).max(40) },
    { required: z.boolean(), min_choices: z.number().int().min(0).max(40), max_choices: z.number().int().min(0).max(40), sort: Sort },
    {
      check: async (d, rec) => {
        const options = rec.options as ModifierOption[];
        if (new Set(options.map((o) => o.id)).size !== options.length) throw new RestaurantError(400, "duplicate_option", "Two options have the same id");
        const min = Number(rec.min_choices ?? 0);
        const max = Number(rec.max_choices ?? 1);
        if (max > 0 && min > max) throw new RestaurantError(400, "invalid_choices", "The minimum cannot be more than the maximum");
        if (Math.max(min, rec.required ? 1 : 0) > options.length) throw new RestaurantError(400, "invalid_choices", "There are fewer options than the minimum");
        for (const o of options) if (o.product_id && o.price_minor < 0) throw new RestaurantError(400, "invalid_option", `"${o.name}" uses a product, so its price cannot be negative`);
        if (!(await allOwned(d, "products", options.map((o) => o.product_id).filter((x): x is string => Boolean(x))))) throw new RestaurantError(400, "invalid_product", "An option points at a product that does not exist");
      },
      beforeDelete: async (d, id) => {
        const rows = await query<{ group_ids: string }>(`SELECT group_ids FROM rest_items WHERE user_id = $1`, [d]);
        if (rows.some((r) => parseList(r.group_ids).includes(id))) throw new RestaurantError(409, "in_use", "Menu items still use these options");
      },
    }
  ),
  "happy-hours": entity(
    "rest_happy_hours",
    "Happy hour",
    { name: "text", days: "json", start_min: "int", end_min: "int", percent_off: "int", section_ids: "json", active: "bool" },
    { name: Name, start_min: Minute, end_min: Minute },
    { days: Days, percent_off: z.number().int().min(0).max(100), section_ids: z.array(Id).max(60), active: z.boolean() },
    { refs: { section_ids: "rest_sections" } }
  ),
} satisfies Record<string, EntityDef>;

export type EntityName = keyof typeof ENTITIES;
export function isEntity(v: string): v is EntityName {
  return Object.prototype.hasOwnProperty.call(ENTITIES, v);
}
export function entityDef(name: EntityName): EntityDef {
  return ENTITIES[name];
}

export type SetupRecord = Record<string, unknown> & { id: string };

function toRecord(def: EntityDef, r: Record<string, unknown>): SetupRecord {
  const out: SetupRecord = { id: String(r.id) };
  for (const [col, kind] of Object.entries(def.columns)) {
    const v = r[col];
    out[col] = kind === "json" ? parseList<unknown>(v as string | null) : kind === "bool" ? v === true : kind === "int" ? (v === null || v === undefined ? null : Number(v)) : (v ?? null);
  }
  return out;
}

export async function listEntity(dataId: string, name: EntityName): Promise<SetupRecord[]> {
  const def = entityDef(name);
  const order = "sort" in def.columns ? "sort ASC, created_at ASC, id ASC" : "created_at ASC, id ASC";
  const rows = await query<Record<string, unknown>>(`SELECT id, ${Object.keys(def.columns).join(", ")} FROM ${def.table} WHERE user_id = $1 ORDER BY ${order} LIMIT 2000`, [dataId]);
  return rows.map((r) => toRecord(def, r));
}

export async function getEntity(dataId: string, name: EntityName, id: string): Promise<SetupRecord | null> {
  const def = entityDef(name);
  const r = await queryOne<Record<string, unknown>>(`SELECT id, ${Object.keys(def.columns).join(", ")} FROM ${def.table} WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return r ? toRecord(def, r) : null;
}

async function assertRefs(dataId: string, def: EntityDef, data: Record<string, unknown>): Promise<void> {
  for (const [field, table] of Object.entries(def.refs ?? {})) {
    const v = data[field];
    const ids = Array.isArray(v) ? (v as string[]) : typeof v === "string" ? [v] : [];
    if (!(await allOwned(dataId, table, ids))) throw new RestaurantError(400, "invalid_reference", `${def.label}: ${field.replace(/_ids?$/, "").replace(/_/g, " ")} not found`);
  }
}

const encode = (kind: Kind, v: unknown): unknown => (kind === "json" ? JSON.stringify(v) : v);

export async function createEntity(dataId: string, name: EntityName, data: Record<string, unknown>): Promise<SetupRecord> {
  const def = entityDef(name);
  await assertRefs(dataId, def, data);
  await def.check?.(dataId, data, null);
  const id = randomUUID();
  const cols = Object.keys(def.columns).filter((c) => data[c] !== undefined);
  await query(
    `INSERT INTO ${def.table} (id, user_id, ${cols.join(", ")}) VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(", ")})`,
    [id, dataId, ...cols.map((c) => encode(def.columns[c], data[c]))]
  );
  const rec = await getEntity(dataId, name, id);
  if (!rec) throw new Error(`${def.label} vanished after insert`);
  return rec;
}

export async function updateEntity(dataId: string, name: EntityName, id: string, patch: Record<string, unknown>): Promise<SetupRecord> {
  const def = entityDef(name);
  const cur = await getEntity(dataId, name, id);
  if (!cur) throw new RestaurantError(404, "not_found", `${def.label} not found`);
  await assertRefs(dataId, def, patch);
  await def.check?.(dataId, { ...cur, ...patch }, id);
  const cols = Object.keys(def.columns).filter((c) => patch[c] !== undefined);
  if (cols.length > 0) {
    await query(`UPDATE ${def.table} SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(", ")}, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId, ...cols.map((c) => encode(def.columns[c], patch[c]))]);
  }
  return (await getEntity(dataId, name, id)) ?? cur;
}

export async function deleteEntity(dataId: string, name: EntityName, id: string): Promise<boolean> {
  const def = entityDef(name);
  if (!(await getEntity(dataId, name, id))) throw new RestaurantError(404, "not_found", `${def.label} not found`);
  await def.beforeDelete?.(dataId, id);
  const rows = await query<{ id: string }>(`DELETE FROM ${def.table} WHERE id = $1 AND user_id = $2 RETURNING id`, [id, dataId]);
  if (name === "tables") await revokeShareTokens("dine_table", id);
  return rows.length > 0;
}

/* ── table QR codes ──────────────────────────────────────────────────────── */

const QR_TTL_DAYS = 3650;

/** New QR link for a table. The old code stops working: only the hash of the link is stored. */
export async function issueTableLink(dataId: string, tableId: string, orgSlug: string): Promise<{ url: string; token: string }> {
  if (!(await allOwned(dataId, "rest_tables", [tableId]))) throw new RestaurantError(404, "not_found", "Table not found");
  await revokeShareTokens("dine_table", tableId);
  const share = await issueShareToken(dataId, "dine_table", tableId, QR_TTL_DAYS);
  return { token: share.token, url: `${appOrigin()}/dine/${orgSlug}/t/${share.token}` };
}

/* ── kitchen screens ─────────────────────────────────────────────────────── */

export const KitchenLinkSchema = z.object({ name: Name, station_ids: z.array(Id).max(30).optional(), pin: z.string().regex(PIN_RE, "4 to 6 digits").nullable().optional() }).strict();

export interface KitchenLinkDTO {
  id: string;
  name: string;
  station_ids: string[];
  has_pin: boolean;
  revoked_at: string | null;
  created_at: string;
}

interface LinkRow {
  id: string;
  name: string;
  station_ids: string;
  pin_hash: string | null;
  revoked_at: string | Date | null;
  created_at: string | Date;
}

const toLink = (r: LinkRow): KitchenLinkDTO => ({ id: r.id, name: r.name, station_ids: parseList(r.station_ids), has_pin: Boolean(r.pin_hash), revoked_at: iso(r.revoked_at), created_at: iso(r.created_at) ?? "" });

export async function listKitchenLinks(dataId: string): Promise<KitchenLinkDTO[]> {
  return (await query<LinkRow>(`SELECT id, name, station_ids, pin_hash, revoked_at, created_at FROM rest_kitchen_links WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at ASC LIMIT 100`, [dataId])).map(toLink);
}

/** New kitchen screen; the link is shown once. */
export async function createKitchenLink(dataId: string, input: z.infer<typeof KitchenLinkSchema>, actorId: string | null): Promise<{ link: KitchenLinkDTO; url: string; token: string }> {
  if (!(await allOwned(dataId, "rest_stations", input.station_ids ?? []))) throw new RestaurantError(400, "invalid_reference", "Station not found");
  const id = randomUUID();
  await query(`INSERT INTO rest_kitchen_links (id, user_id, name, station_ids, pin_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6)`, [id, dataId, input.name, JSON.stringify(input.station_ids ?? []), input.pin ? hashPin(input.pin) : null, actorId]);
  const share = await issueShareToken(dataId, "kitchen", id, 730);
  const link = (await listKitchenLinks(dataId)).find((l) => l.id === id);
  if (!link) throw new Error("Kitchen link vanished");
  return { link, url: share.url, token: share.token };
}

export async function revokeKitchenLink(dataId: string, id: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`UPDATE rest_kitchen_links SET revoked_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`, [id, dataId]);
  if (rows.length > 0) await revokeShareTokens("kitchen", id);
  return rows.length > 0;
}

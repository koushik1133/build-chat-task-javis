import type { PoolClient, QueryResultRow } from "pg";
import { isConcurrencyConflict, query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { getOrgSettings } from "@/lib/org-settings";
import { getRegister, PosError } from "@/lib/pos/registers";
import { tableExists } from "@/lib/table-exists";
import { parseSettings, SettingsPatchSchema, type RestaurantSettings, type SettingsPatch } from "./pure";

/** Shared server plumbing for the hospitality module. Domain errors reuse PosError (mapped by posError). */
export { PosError as RestaurantError };

export async function restaurantAvailable(): Promise<boolean> {
  return tableExists("rest_tabs");
}

export const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

export function parseList<T = string>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export interface Tx {
  rows<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<T | null>;
}

const toTx = (c: PoolClient): Tx => ({
  rows: async <T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> => (await c.query<T>(sql, params)).rows,
  one: async <T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T | null> => (await c.query<T>(sql, params)).rows[0] ?? null,
});

/** A transaction that returns a value, retried on optimistic conflicts (and local Postgres deadlocks). */
export async function inTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withRetry(async () => {
    let out: { value: T } | null = null;
    try {
      await transaction(async (c) => {
        out = { value: await fn(toTx(c)) };
      });
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
      if (code === "40P01" && !isConcurrencyConflict(err)) throw Object.assign(new Error("deadlock, retry"), { code: "40001" });
      throw err;
    }
    if (!out) throw new Error("Transaction produced no result");
    return (out as { value: T }).value;
  }, 6);
}

/** True when every id exists in `table` for this workspace. */
export async function allOwned(dataId: string, table: "rest_tables" | "rest_areas" | "rest_stations" | "rest_menus" | "rest_sections" | "rest_modifier_groups" | "products" | "crm_contacts", ids: readonly string[]): Promise<boolean> {
  const uniq = [...new Set(ids)];
  if (uniq.length === 0) return true;
  const live = table === "products" || table === "crm_contacts" ? " AND deleted_at IS NULL" : "";
  const rows = await query<{ id: string }>(`SELECT id FROM ${table} WHERE user_id = $1 AND id = ANY($2::text[])${live}`, [dataId, uniq]);
  return rows.length === uniq.length;
}

export interface RestaurantContext {
  settings: RestaurantSettings;
  timezone: string;
  currency: string;
}

export async function getSettings(dataId: string): Promise<RestaurantSettings> {
  const r = await queryOne<{ data: string }>(`SELECT data FROM rest_settings WHERE user_id = $1`, [dataId]).catch(() => null);
  return parseSettings(r?.data);
}

/** Settings plus the workspace time zone, and the currency of the till the floor sells on (workspace currency when none is chosen). */
export async function getContext(dataId: string): Promise<RestaurantContext> {
  const [settings, org] = await Promise.all([getSettings(dataId), getOrgSettings(dataId)]);
  const register = settings.register_id ? await getRegister(dataId, settings.register_id).catch(() => null) : null;
  return { settings, timezone: org.timezone, currency: (register?.currency ?? org.currency).toUpperCase() };
}

export async function updateSettings(dataId: string, patch: SettingsPatch): Promise<RestaurantSettings> {
  const clean = SettingsPatchSchema.parse(patch);
  if (clean.register_id) {
    const reg = await getRegister(dataId, clean.register_id);
    if (!reg || !reg.active) throw new PosError(400, "invalid_register", "Choose an active register");
  }
  const next = { ...(await getSettings(dataId)), ...clean };
  if (next.min_party > next.max_party) throw new PosError(400, "invalid_party", "The smallest party cannot be larger than the biggest");
  if (next.kitchen_warn_min >= next.kitchen_late_min) throw new PosError(400, "invalid_kitchen", "The late time must be after the warning time");
  await withRetry(() =>
    query(`INSERT INTO rest_settings (user_id, data, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`, [dataId, JSON.stringify(next)])
  );
  return getSettings(dataId);
}

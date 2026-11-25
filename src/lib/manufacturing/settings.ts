import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { parseOrgSettings } from "@/lib/org-settings";

/**
 * Manufacturing preferences, stored under the `manufacturing` key of
 * `organizations.settings` (JSON TEXT). Other keys are preserved on update.
 */
export interface ManufacturingSettings {
  /** Overhead applied on top of material + labour, in percent. */
  overhead_pct: number;
  /** Planner lead times (days) when a product has no better information. */
  default_make_days: number;
  default_buy_days: number;
  /** Issue materials automatically when a completion is recorded. */
  backflush: boolean;
}

export const DEFAULT_MANUFACTURING_SETTINGS: ManufacturingSettings = { overhead_pct: 0, default_make_days: 2, default_buy_days: 7, backflush: false };

export const ManufacturingSettingsPatchSchema = z
  .object({
    overhead_pct: z.number().min(0).max(500).optional(),
    default_make_days: z.number().int().min(0).max(365).optional(),
    default_buy_days: z.number().int().min(0).max(365).optional(),
    backflush: z.boolean().optional(),
  })
  .strict();
export type ManufacturingSettingsPatch = z.infer<typeof ManufacturingSettingsPatchSchema>;

/** Pure: typed view with defaults; invalid stored values fall back. */
export function toManufacturingSettings(raw: unknown): ManufacturingSettings {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const num = (v: unknown, d: number, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : d);
  return {
    overhead_pct: num(r.overhead_pct, DEFAULT_MANUFACTURING_SETTINGS.overhead_pct, 500),
    default_make_days: Math.trunc(num(r.default_make_days, DEFAULT_MANUFACTURING_SETTINGS.default_make_days, 365)),
    default_buy_days: Math.trunc(num(r.default_buy_days, DEFAULT_MANUFACTURING_SETTINGS.default_buy_days, 365)),
    backflush: r.backflush === true,
  };
}

export async function getManufacturingSettings(dataId: string): Promise<ManufacturingSettings> {
  const row = await queryOne<{ settings: string | null }>(`SELECT settings FROM organizations WHERE owner_user_id = $1`, [dataId]).catch(() => null);
  return toManufacturingSettings(parseOrgSettings(row?.settings).manufacturing);
}

export async function updateManufacturingSettings(dataId: string, patch: ManufacturingSettingsPatch): Promise<ManufacturingSettings> {
  const row = await queryOne<{ settings: string | null }>(`SELECT settings FROM organizations WHERE owner_user_id = $1`, [dataId]);
  const all = parseOrgSettings(row?.settings);
  const next = toManufacturingSettings({ ...toManufacturingSettings(all.manufacturing), ...patch });
  await query(`UPDATE organizations SET settings = $2, updated_at = NOW() WHERE owner_user_id = $1`, [dataId, JSON.stringify({ ...all, manufacturing: next })]);
  return next;
}

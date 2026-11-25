import { createHash } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { DEFAULT_LOCATION_NOTICE, LOCATION_MODES, MAX_SITES, type ClockSite, type LocationMode } from "./pure";

/** Org-level time clock settings (one row per data id, created on first write). */

export interface ClockSettings {
  crew_pin_required: boolean;
  location_mode: LocationMode;
  location_notice: string;
  sites: ClockSite[];
  paid_breaks: boolean;
  max_shift_hours: number;
}

interface Row {
  crew_pin_required: boolean;
  location_mode: string;
  location_notice: string | null;
  sites: string | null;
  paid_breaks: boolean;
  max_shift_hours: number;
}

const SiteSchema = z
  .object({ label: z.string().trim().min(1).max(120), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), radius_m: z.number().int().min(25).max(50_000) })
  .strict();

export const ClockSettingsPatchSchema = z
  .object({
    crew_pin_required: z.boolean().optional(),
    location_mode: z.enum(LOCATION_MODES).optional(),
    location_notice: z.string().trim().max(1000).nullable().optional(),
    sites: z.array(SiteSchema).max(MAX_SITES).optional(),
    paid_breaks: z.boolean().optional(),
    max_shift_hours: z.number().int().min(4).max(24).optional(),
  })
  .strict();
export type ClockSettingsPatch = z.infer<typeof ClockSettingsPatchSchema>;

export const DEFAULT_CLOCK_SETTINGS: ClockSettings = { crew_pin_required: false, location_mode: "off", location_notice: DEFAULT_LOCATION_NOTICE, sites: [], paid_breaks: false, max_shift_hours: 16 };

export function parseSites(raw: string | null | undefined): ClockSite[] {
  if (!raw) return [];
  try {
    const parsed = z.array(SiteSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.slice(0, MAX_SITES) : [];
  } catch {
    return [];
  }
}

function toSettings(r: Row): ClockSettings {
  return {
    crew_pin_required: r.crew_pin_required === true,
    location_mode: (LOCATION_MODES as readonly string[]).includes(r.location_mode) ? (r.location_mode as LocationMode) : "off",
    location_notice: r.location_notice?.trim() || DEFAULT_LOCATION_NOTICE,
    sites: parseSites(r.sites),
    paid_breaks: r.paid_breaks === true,
    max_shift_hours: Number(r.max_shift_hours) || 16,
  };
}

const COLS = "crew_pin_required, location_mode, location_notice, sites, paid_breaks, max_shift_hours";

export async function getClockSettings(dataId: string): Promise<ClockSettings> {
  const row = await queryOne<Row>(`SELECT ${COLS} FROM time_clock_settings WHERE user_id = $1`, [dataId]);
  return row ? toSettings(row) : { ...DEFAULT_CLOCK_SETTINGS };
}

/** Make sure the settings row exists; pay run approval serialises on it. */
export async function ensureClockSettings(dataId: string): Promise<void> {
  await query(`INSERT INTO time_clock_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [dataId]);
}

export async function updateClockSettings(dataId: string, patch: ClockSettingsPatch): Promise<ClockSettings> {
  await ensureClockSettings(dataId);
  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [dataId];
  const put = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.crew_pin_required !== undefined) put("crew_pin_required", patch.crew_pin_required);
  if (patch.location_mode !== undefined) put("location_mode", patch.location_mode);
  if (patch.location_notice !== undefined) put("location_notice", patch.location_notice || null);
  if (patch.sites !== undefined) put("sites", JSON.stringify(patch.sites));
  if (patch.paid_breaks !== undefined) put("paid_breaks", patch.paid_breaks);
  if (patch.max_shift_hours !== undefined) put("max_shift_hours", patch.max_shift_hours);
  const rows = await query<Row>(`UPDATE time_clock_settings SET ${sets.join(", ")} WHERE user_id = $1 RETURNING ${COLS}`, params);
  return toSettings(rows[0]);
}

/** Version of the notice a person agreed to; changing the wording asks everyone again. */
export function noticeHash(notice: string): string {
  return createHash("sha256").update(notice.trim()).digest("hex").slice(0, 32);
}

const consentId = (dataId: string, staffId: string) => createHash("sha256").update(`${dataId}|${staffId}`).digest("hex");

export async function hasLocationConsent(dataId: string, staffId: string, notice: string): Promise<boolean> {
  const row = await queryOne<{ notice_hash: string; withdrawn_at: string | null }>(`SELECT notice_hash, withdrawn_at FROM time_clock_consents WHERE id = $1 AND user_id = $2`, [consentId(dataId, staffId), dataId]);
  return Boolean(row && !row.withdrawn_at && row.notice_hash === noticeHash(notice));
}

export async function setLocationConsent(dataId: string, staffId: string, notice: string, agree: boolean): Promise<void> {
  if (agree) {
    await query(
      `INSERT INTO time_clock_consents (id, user_id, staff_id, notice_hash, agreed_at) VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (id) DO UPDATE SET notice_hash = EXCLUDED.notice_hash, agreed_at = NOW(), withdrawn_at = NULL, updated_at = NOW()`,
      [consentId(dataId, staffId), dataId, staffId, noticeHash(notice)]
    );
    return;
  }
  await query(`UPDATE time_clock_consents SET withdrawn_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND withdrawn_at IS NULL`, [consentId(dataId, staffId), dataId]);
}

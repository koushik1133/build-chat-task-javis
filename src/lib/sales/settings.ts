import { queryOne, query } from "@/lib/dsql";
import { MissedCallSettingsSchema, ScoringSettingsSchema, type MissedCallSettings, type ScoringSettings } from "./types";

/** Per-org sales settings. One row per kind so saving one screen never undoes another. */

async function load(dataId: string, kind: "scoring" | "missed_call"): Promise<unknown> {
  const row = await queryOne<{ config: string }>(`SELECT config FROM sales_settings WHERE user_id = $1 AND kind = $2`, [dataId, kind]);
  try {
    return JSON.parse(row?.config ?? "{}") as unknown;
  } catch {
    return {};
  }
}

async function save(dataId: string, kind: "scoring" | "missed_call", config: object): Promise<void> {
  await query(
    `INSERT INTO sales_settings (user_id, kind, config, updated_at) VALUES ($1, $2, $3, NOW()) ON CONFLICT (user_id, kind) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
    [dataId, kind, JSON.stringify(config)]
  );
}

export async function getScoringSettings(dataId: string): Promise<ScoringSettings> {
  const r = ScoringSettingsSchema.safeParse(await load(dataId, "scoring"));
  return r.success ? r.data : ScoringSettingsSchema.parse({});
}
export async function saveScoringSettings(dataId: string, s: ScoringSettings): Promise<ScoringSettings> {
  await save(dataId, "scoring", s);
  return s;
}

export async function getMissedCallSettings(dataId: string): Promise<MissedCallSettings> {
  const r = MissedCallSettingsSchema.safeParse(await load(dataId, "missed_call"));
  return r.success ? r.data : MissedCallSettingsSchema.parse({});
}
export async function saveMissedCallSettings(dataId: string, s: MissedCallSettings): Promise<MissedCallSettings> {
  await save(dataId, "missed_call", s);
  return s;
}

/** Orgs with scoring switched on (the stored JSON is written by `save`, so the text match is exact). */
export async function scoringOrgs(): Promise<string[]> {
  const rows = await query<{ user_id: string }>(`SELECT user_id FROM sales_settings WHERE kind = 'scoring' AND config LIKE '%"enabled":true%' ORDER BY user_id LIMIT 2000`);
  return rows.map((r) => r.user_id);
}

import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { safeHttpsUrl } from "./pure";
import { partialOf } from "@/lib/validation/partial";

export interface ReputationSettings {
  low_rating_threshold: number;
  alerts_enabled: boolean;
  /** Where "write a public review" goes when a campaign names no link of its own. */
  public_review_url: string | null;
  wall_enabled: boolean;
  reply_tone: "warm" | "neutral" | "formal";
  reply_signature: string | null;
}
const DEFAULTS: ReputationSettings = { low_rating_threshold: 2, alerts_enabled: true, public_review_url: null, wall_enabled: true, reply_tone: "warm", reply_signature: null };

export const SettingsSchema = partialOf(z
  .object({
    low_rating_threshold: z.number().int().min(1).max(4),
    alerts_enabled: z.boolean(),
    public_review_url: z.string().trim().max(500).nullable(),
    wall_enabled: z.boolean(),
    reply_tone: z.enum(["warm", "neutral", "formal"]),
    reply_signature: z.string().trim().max(200).nullable(),
  }))
  .strict()
  .refine((v) => !v.public_review_url || safeHttpsUrl(v.public_review_url) !== null, { path: ["public_review_url"], message: "Use a full https link" });

export async function getSettings(dataId: string): Promise<ReputationSettings> {
  const r = await queryOne<ReputationSettings>(`SELECT low_rating_threshold, alerts_enabled, public_review_url, wall_enabled, reply_tone, reply_signature FROM reputation_settings WHERE user_id = $1`, [dataId]);
  if (!r) return { ...DEFAULTS };
  return { ...r, low_rating_threshold: Number(r.low_rating_threshold), reply_tone: r.reply_tone ?? "warm" };
}

export async function saveSettings(dataId: string, patch: z.infer<typeof SettingsSchema>): Promise<ReputationSettings> {
  const s = { ...(await getSettings(dataId)), ...patch };
  await query(
    `INSERT INTO reputation_settings (user_id, low_rating_threshold, alerts_enabled, public_review_url, wall_enabled, reply_tone, reply_signature, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
     ON CONFLICT (user_id) DO UPDATE SET low_rating_threshold = $2, alerts_enabled = $3, public_review_url = $4, wall_enabled = $5, reply_tone = $6, reply_signature = $7, updated_at = NOW()`,
    [dataId, s.low_rating_threshold, s.alerts_enabled, safeHttpsUrl(s.public_review_url), s.wall_enabled, s.reply_tone, s.reply_signature]
  );
  return getSettings(dataId);
}

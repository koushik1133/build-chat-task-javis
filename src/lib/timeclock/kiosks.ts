import { randomBytes, randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { appOrigin, hashToken } from "@/lib/share-tokens";
import { WorkforceError } from "@/lib/workforce/staff";
import { shortName } from "./pure";

/** Shared clock-in screens. The link token is shown once; only its sha256 is stored. */

export interface Kiosk {
  id: string;
  name: string;
  site_label: string | null;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}
interface Row {
  id: string;
  name: string;
  site_label: string | null;
  created_at: string | Date;
  last_seen_at: string | Date | null;
  revoked_at: string | Date | null;
}
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());
const toKiosk = (r: Row): Kiosk => ({ id: r.id, name: r.name, site_label: r.site_label, created_at: iso(r.created_at) as string, last_seen_at: iso(r.last_seen_at), revoked_at: iso(r.revoked_at) });
const COLS = "id, name, site_label, created_at, last_seen_at, revoked_at";
export const MAX_KIOSKS = 100;

export const KioskInputSchema = z.object({ name: z.string().trim().min(1).max(120), site_label: z.string().trim().max(120).nullable().optional() }).strict();

export async function listKiosks(dataId: string): Promise<Kiosk[]> {
  return (await query<Row>(`SELECT ${COLS} FROM time_clock_kiosks WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`, [dataId])).map(toKiosk);
}

export async function createKiosk(dataId: string, input: z.infer<typeof KioskInputSchema>, actor: string): Promise<{ kiosk: Kiosk; url: string }> {
  const n = await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM time_clock_kiosks WHERE user_id = $1 AND revoked_at IS NULL`, [dataId]);
  if (Number(n?.n ?? 0) >= MAX_KIOSKS) throw new WorkforceError(409, `You can have up to ${MAX_KIOSKS} kiosks. Turn one off first.`);
  const token = randomBytes(32).toString("base64url");
  const rows = await query<Row>(`INSERT INTO time_clock_kiosks (id, user_id, name, site_label, token_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`, [randomUUID(), dataId, input.name, input.site_label || null, hashToken(token), actor]);
  return { kiosk: toKiosk(rows[0]), url: `${appOrigin()}/m/kiosk/${token}` };
}

export async function revokeKiosk(dataId: string, id: string): Promise<Kiosk> {
  const rows = await query<Row>(`UPDATE time_clock_kiosks SET revoked_at = COALESCE(revoked_at, NOW()) WHERE user_id = $1 AND id = $2 RETURNING ${COLS}`, [dataId, id]);
  if (!rows[0]) throw new WorkforceError(404, "Kiosk not found");
  return toKiosk(rows[0]);
}

export interface LiveKiosk {
  id: string;
  user_id: string;
  name: string;
  site_label: string | null;
}

/** Resolve a kiosk link; null when unknown or turned off (not told apart). */
export async function resolveKiosk(token: string): Promise<LiveKiosk | null> {
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(token)) return null;
  const row = await queryOne<LiveKiosk>(`SELECT id, user_id, name, site_label FROM time_clock_kiosks WHERE token_hash = $1 AND revoked_at IS NULL`, [hashToken(token)]);
  if (row) query(`UPDATE time_clock_kiosks SET last_seen_at = NOW() WHERE id = $1`, [row.id]).catch(() => undefined);
  return row;
}

/** People shown on the shared screen: only those with a clock PIN, first name and initial. */
export async function kioskPeople(dataId: string): Promise<Array<{ id: string; name: string }>> {
  const rows = await query<{ id: string; display_name: string }>(
    `SELECT s.id, s.display_name FROM staff_profiles s JOIN time_clock_pins p ON p.id = s.id AND p.user_id = s.user_id WHERE s.user_id = $1 AND s.active = TRUE ORDER BY s.display_name ASC LIMIT 500`,
    [dataId]
  );
  return rows.map((r) => ({ id: r.id, name: shortName(r.display_name) }));
}

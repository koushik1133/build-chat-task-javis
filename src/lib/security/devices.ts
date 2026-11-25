import { query, queryOne } from "@/lib/dsql";
import { clientIp } from "@/lib/request-limits";
import { sha256 } from "./session-state";

/** Devices and sign ins: what a person sees under "Where you are signed in". */

export const DEVICE_COOKIE = "kh_device";
export const DEVICE_COOKIE_RE = /^[a-f0-9]{32}$/;
/** How often `last_seen_at` is written for a live session. */
const TOUCH_MS = 10 * 60 * 1000;

/** "Chrome on macOS" from a User-Agent. Deliberately coarse. */
export function deviceLabel(ua: string | null | undefined): string {
  const s = ua ?? "";
  if (!s) return "Unknown device";
  const browser = /Edg(e|A|iOS)?\//.test(s) ? "Edge" : /OPR\/|Opera/.test(s) ? "Opera" : /SamsungBrowser\//.test(s) ? "Samsung Internet" : /Firefox\/|FxiOS\//.test(s) ? "Firefox" : /Chrome\/|CriOS\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : "Browser";
  const os = /iPhone/.test(s) ? "iPhone" : /iPad/.test(s) ? "iPad" : /Android/.test(s) ? "Android" : /Windows/.test(s) ? "Windows" : /Mac OS X|Macintosh/.test(s) ? "macOS" : /CrOS/.test(s) ? "ChromeOS" : /Linux/.test(s) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

/** Network part only (/24 or /48): enough to recognise a place, not an exact address. */
export function ipPrefix(ip: string | null | undefined): string | null {
  const s = ip?.trim() ?? "";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return `${s.split(".").slice(0, 3).join(".")}.x`;
  if (s.includes(":")) return `${s.split(":").slice(0, 3).join(":")}:…`;
  return null;
}

export interface SeenInput {
  userId: string;
  email: string | null;
  sessionId: string;
  /** Value of the device cookie, if the browser has one. */
  device: string | null;
  headers: Headers;
}

/**
 * Record a sign in the first time its session is seen, and alert the person when the device is new. The inserts decide
 * the winner, so parallel first requests send one email. Never throws.
 */
export async function noteSession(input: SeenInput, known: { known: boolean; lastSeenAt: number | null }, now = Date.now()): Promise<void> {
  try {
    if (known.known && known.lastSeenAt !== null && now - known.lastSeenAt < TOUCH_MS) return;
    const label = deviceLabel(input.headers.get("user-agent"));
    const prefix = ipPrefix(clientIp({ headers: input.headers } as Request));
    if (known.known) {
      const s = await query<{ device_id: string | null }>(`UPDATE account_sessions SET last_seen_at = NOW(), ip_prefix = $3 WHERE session_id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING device_id`, [input.sessionId, input.userId, prefix]);
      if (s[0]?.device_id) await query(`UPDATE account_devices SET last_seen_at = NOW() WHERE id = $1 AND user_id = $2`, [s[0].device_id, input.userId]);
      return;
    }
    // Without a device cookie fall back to the browser family: a coarser key never hides a new kind of device.
    const deviceId = sha256(`device:${input.userId}:${input.device && DEVICE_COOKIE_RE.test(input.device) ? input.device : `ua:${label}`}`);
    const created = await query<{ session_id: string }>(
      `INSERT INTO account_sessions (session_id, user_id, device_id, label, ip_prefix) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (session_id) DO NOTHING RETURNING session_id`,
      [input.sessionId, input.userId, deviceId, label, prefix]
    );
    if (created.length === 0) return;
    const others = await queryOne<{ id: string }>(`SELECT id FROM account_devices WHERE user_id = $1 AND id <> $2 LIMIT 1`, [input.userId, deviceId]);
    const fresh = await query<{ id: string }>(`INSERT INTO account_devices (id, user_id, label) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING RETURNING id`, [deviceId, input.userId, label]);
    if (fresh.length === 0) {
      await query(`UPDATE account_devices SET last_seen_at = NOW() WHERE id = $1 AND user_id = $2`, [deviceId, input.userId]);
      return;
    }
    // The very first device on file is the one the account was made with.
    if (others && input.email) {
      const { sendSecurityEmail } = await import("./emails");
      await sendSecurityEmail(input.userId, input.email, "newDevice", { device: label, network: prefix ?? "?" });
    }
  } catch (err) {
    console.error("[security] could not record the sign in:", err instanceof Error ? err.message : err);
  }
}

export interface SessionView {
  id: string;
  label: string;
  network: string | null;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

/** Sign ins used in the last 60 days. Ids shown to the browser are hashes, never the session id. */
export async function listSessions(userId: string, currentSessionId: string | null): Promise<SessionView[]> {
  const rows = await query<{ session_id: string; label: string | null; ip_prefix: string | null; created_at: string; last_seen_at: string }>(
    `SELECT session_id, label, ip_prefix, created_at, last_seen_at FROM account_sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND last_seen_at > NOW() - INTERVAL '60 days' ORDER BY last_seen_at DESC LIMIT 50`,
    [userId]
  );
  return rows.map((r) => ({
    id: publicSessionId(r.session_id),
    label: r.label ?? "Unknown device",
    network: r.ip_prefix,
    created_at: r.created_at,
    last_seen_at: r.last_seen_at,
    current: r.session_id === currentSessionId,
  }));
}

export function publicSessionId(sessionId: string): string {
  return sha256(`session:${sessionId}`).slice(0, 32);
}

/** Sign one device out. Its next request is refused even while its token is still valid. */
export async function revokeSession(userId: string, publicId: string): Promise<boolean> {
  const rows = await query<{ session_id: string }>(`SELECT session_id FROM account_sessions WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
  const hit = rows.find((r) => publicSessionId(r.session_id) === publicId);
  if (!hit) return false;
  const done = await query<{ session_id: string }>(`UPDATE account_sessions SET revoked_at = NOW(), recovery_until = NULL, step_up_until = NULL WHERE session_id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING session_id`, [hit.session_id, userId]);
  return done.length === 1;
}

/** Also covers sign ins this app has not seen yet: everything that began before now is refused, except one session. */
export async function revokeAllSessions(userId: string, except: string | null): Promise<number> {
  await query(
    `INSERT INTO account_security (user_id, failed_count, signed_out_before, signed_out_except, updated_at) VALUES ($1, 0, NOW(), $2, NOW())
     ON CONFLICT (user_id) DO UPDATE SET signed_out_before = NOW(), signed_out_except = $2, updated_at = NOW()`,
    [userId, except]
  );
  const rows = await query<{ session_id: string }>(
    `UPDATE account_sessions SET revoked_at = NOW(), recovery_until = NULL, step_up_until = NULL WHERE user_id = $1 AND revoked_at IS NULL AND session_id <> $2 RETURNING session_id`,
    [userId, except ?? ""]
  );
  return rows.length;
}

import { createHash, randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { escapeIcsText, foldLine, icsDate } from "@/lib/calsync/ics";
import { decryptSecret, encryptSecret } from "@/lib/secure-store";
import { outboundUrlRefusal, type HostLookup } from "@/lib/webhooks/url";
import { notFound, PropertyError } from "./errors";
import { addDays, daysBetween, isYmd, ymd, type FeedInput } from "./pure";
import { isoOrNull, requireUnit, type Ts } from "./store";

/** Calendar feeds for stays: all-day VEVENTs, where DTEND is the departure day (exclusive). */

const MAX_BYTES = 1_000_000;
const MAX_EVENTS = 2_000;

export interface IcsRange {
  uid: string;
  starts_on: string;
  ends_on: string;
  summary: string;
}

function icsDay(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(value.trim());
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  return isYmd(d) ? d : null;
}

/** Pure: booked ranges of a feed. Cancelled and transparent events are ignored, as is anything malformed. */
export function parseIcsRanges(text: string): IcsRange[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const out: IcsRange[] = [];
  let cur: Record<string, string> | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = {}; continue; }
    if (line === "END:VEVENT") {
      if (cur && cur.STATUS !== "CANCELLED" && cur.TRANSP !== "TRANSPARENT" && cur.DTSTART) {
        const start = icsDay(cur.DTSTART);
        let end = cur.DTEND ? icsDay(cur.DTEND) : start ? addDays(start, 1) : null;
        // A timed event that ends later the same day still takes that night.
        if (start && end && end <= start) end = addDays(start, 1);
        if (start && end && daysBetween(start, end) <= 730) out.push({ uid: (cur.UID ?? `${start}-${end}`).slice(0, 200), starts_on: start, ends_on: end, summary: (cur.SUMMARY ?? "Booked").replace(/\\[nN]/g, " ").replace(/\\([,;\\])/g, "$1").slice(0, 200) });
      }
      cur = null;
      if (out.length >= MAX_EVENTS) break;
      continue;
    }
    if (!cur) continue;
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const key = line.slice(0, i).split(";")[0].toUpperCase();
    if (!(key in cur)) cur[key] = line.slice(i + 1);
  }
  return out;
}

export interface FeedDTO {
  id: string;
  unit_id: string;
  unit_name: string;
  name: string;
  host: string;
  active: boolean;
  last_synced_at: string | null;
  last_error: string | null;
}
export async function listFeeds(dataId: string, unitId?: string | null): Promise<FeedDTO[]> {
  const rows = await query<{ id: string; unit_id: string; unit_name: string; name: string; url_host: string; active: boolean; last_synced_at: Ts | null; last_error: string | null }>(
    `SELECT f.id, f.unit_id, u.name AS unit_name, f.name, f.url_host, f.active, f.last_synced_at, f.last_error FROM prop_ics_feeds f JOIN prop_units u ON u.id = f.unit_id AND u.user_id = f.user_id WHERE f.user_id = $1${unitId ? " AND f.unit_id = $2" : ""} ORDER BY f.created_at ASC LIMIT 500`,
    unitId ? [dataId, unitId] : [dataId]
  );
  return rows.map((r) => ({ id: r.id, unit_id: r.unit_id, unit_name: r.unit_name, name: r.name, host: r.url_host, active: r.active === true, last_synced_at: isoOrNull(r.last_synced_at), last_error: r.last_error }));
}

export interface FetchOpts {
  fetchImpl?: typeof fetch;
  lookup?: HostLookup;
}

/** Feed addresses carry a secret, so they are stored encrypted. Private and internal addresses are refused now and again at every fetch. */
export async function addFeed(dataId: string, input: z.infer<typeof FeedInput>, opts: FetchOpts = {}): Promise<FeedDTO> {
  await requireUnit(dataId, input.unit_id);
  const url = input.url.replace(/^webcal:/i, "https:");
  const refusal = await outboundUrlRefusal(url, { lookup: opts.lookup });
  if (refusal) throw new PropertyError("url_not_allowed", refusal, 422);
  const n = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM prop_ics_feeds WHERE user_id = $1 AND unit_id = $2`, [dataId, input.unit_id]);
  if (Number(n?.n ?? 0) >= 10) throw new PropertyError("too_many", "A unit can have at most 10 calendar feeds", 409);
  const id = randomUUID();
  await query(`INSERT INTO prop_ics_feeds (id, user_id, unit_id, name, url_enc, url_host, active) VALUES ($1,$2,$3,$4,$5,$6,TRUE)`, [id, dataId, input.unit_id, input.name, encryptSecret(url), new URL(url).hostname]);
  const out = (await listFeeds(dataId, input.unit_id)).find((f) => f.id === id);
  if (!out) throw notFound("Feed");
  return out;
}

export async function removeFeed(dataId: string, id: string): Promise<boolean> {
  const rows = await query(`DELETE FROM prop_ics_feeds WHERE id = $1 AND user_id = $2 RETURNING id`, [id, dataId]);
  if (rows.length === 0) return false;
  await query(`DELETE FROM prop_blocks WHERE user_id = $1 AND feed_id = $2`, [dataId, id]);
  return true;
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new PropertyError("too_large", "The calendar is larger than 1 MB", 422);
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** Read one feed and replace its blocks. Returns stays that now clash with an imported booking. */
export async function syncFeed(dataId: string, feedId: string, opts: FetchOpts = {}): Promise<{ imported: number; clashes: string[] }> {
  const f = await queryOne<{ id: string; unit_id: string; url_enc: string }>(`SELECT id, unit_id, url_enc FROM prop_ics_feeds WHERE id = $1 AND user_id = $2 AND active = TRUE`, [feedId, dataId]);
  if (!f) throw notFound("Feed");
  try {
    const url = decryptSecret(f.url_enc);
    if (!url) throw new PropertyError("unreadable", "The feed address cannot be read. Add it again.", 409);
    const refusal = await outboundUrlRefusal(url, { lookup: opts.lookup });
    if (refusal) throw new PropertyError("url_not_allowed", refusal, 422);
    // redirect: "error" — a public host must not bounce us to an internal one.
    const res = await (opts.fetchImpl ?? fetch)(url, { redirect: "error", headers: { Accept: "text/calendar", "User-Agent": "KernelHub-Calendar/1.0" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new PropertyError("fetch_failed", `The calendar answered ${res.status}`, 502);
    const text = await readCapped(res);
    if (!/BEGIN:VCALENDAR/.test(text)) throw new PropertyError("not_a_calendar", "That address is not a calendar", 422);
    const today = ymd(new Date());
    const ranges = parseIcsRanges(text).filter((r) => r.ends_on > today);
    const ids = ranges.map(() => randomUUID());
    await withRetry(() =>
      transaction(async (c) => {
        // Same claim as a booking, so an import and a booking for the same dates take turns.
        await c.query(`UPDATE prop_units SET occupancy_version = occupancy_version + 1 WHERE id = $1 AND user_id = $2`, [f.unit_id, dataId]);
        await c.query(`DELETE FROM prop_blocks WHERE user_id = $1 AND feed_id = $2`, [dataId, feedId]);
        if (ranges.length > 0) {
          await c.query(`INSERT INTO prop_blocks (id, user_id, unit_id, feed_id, reason, summary, starts_on, ends_on) SELECT x.id, $1, $2, $3, 'imported', x.s, x.a::date, x.b::date FROM unnest($4::text[], $5::text[], $6::text[], $7::text[]) AS x(id, s, a, b)`, [dataId, f.unit_id, feedId, ids, ranges.map((r) => r.summary), ranges.map((r) => r.starts_on), ranges.map((r) => r.ends_on)]);
        }
      })
    );
    // Our own stays come back through the other site's feed, so only a range that differs from the stay is a clash.
    const clashes = await query<{ code: string }>(
      `SELECT DISTINCT s.code FROM prop_stays s JOIN prop_blocks b ON b.user_id = s.user_id AND b.unit_id = s.unit_id AND b.feed_id = $2 AND b.starts_on < s.check_out AND b.ends_on > s.check_in WHERE s.user_id = $1 AND s.status IN ('held', 'confirmed', 'checked_in') AND NOT (b.starts_on = s.check_in AND b.ends_on = s.check_out)`,
      [dataId, feedId]
    );
    await query(`UPDATE prop_ics_feeds SET last_synced_at = NOW(), last_error = $3 WHERE id = $1 AND user_id = $2`, [feedId, dataId, clashes.length > 0 ? `Overlaps stay ${clashes.map((x) => x.code).join(", ")}`.slice(0, 300) : null]);
    return { imported: ranges.length, clashes: clashes.map((x) => x.code) };
  } catch (err) {
    const msg = err instanceof PropertyError ? err.message : "The calendar could not be read";
    await query(`UPDATE prop_ics_feeds SET last_synced_at = NOW(), last_error = $3 WHERE id = $1 AND user_id = $2`, [feedId, dataId, msg.slice(0, 300)]).catch(() => undefined);
    if (err instanceof PropertyError) throw err;
    throw new PropertyError("fetch_failed", msg, 502);
  }
}

/** Cron: feeds not read for half an hour. */
export async function syncDueFeeds(limit = 20, opts: FetchOpts & { budgetMs?: number } = {}): Promise<{ synced: number; failed: number }> {
  const out = { synced: 0, failed: 0 };
  const deadline = Date.now() + (opts.budgetMs ?? 20_000);
  const due = await query<{ id: string; user_id: string }>(
    `UPDATE prop_ics_feeds SET last_synced_at = NOW() WHERE id IN (SELECT id FROM prop_ics_feeds WHERE active = TRUE AND (last_synced_at IS NULL OR last_synced_at < NOW() - INTERVAL '30 minutes') ORDER BY last_synced_at ASC NULLS FIRST LIMIT $1)
      AND (last_synced_at IS NULL OR last_synced_at < NOW() - INTERVAL '30 minutes') RETURNING id, user_id`,
    [limit]
  );
  for (const [i, f] of due.entries()) {
    if (Date.now() > deadline) {
      // Claimed but not reached: due again at once, so a slow calendar only delays itself.
      await query(`UPDATE prop_ics_feeds SET last_synced_at = NOW() - INTERVAL '31 minutes' WHERE id = ANY($1::text[])`, [due.slice(i).map((x) => x.id)]).catch(() => undefined);
      break;
    }
    try {
      await syncFeed(f.user_id, f.id, opts);
      out.synced++;
    } catch {
      out.failed++;
    }
  }
  return out;
}

/** The unit's own calendar for other booking sites: taken dates only, never who. */
export async function exportIcs(token: string): Promise<{ body: string; unit: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const u = await queryOne<{ id: string; user_id: string; name: string }>(`SELECT id, user_id, name FROM prop_units WHERE ics_token_hash = $1 AND status = 'active'`, [createHash("sha256").update(token).digest("hex")]);
  if (!u) return null;
  const [stays, leases, blocks] = await Promise.all([
    query<{ id: string; a: string; b: string }>(`SELECT id, check_in::text AS a, check_out::text AS b FROM prop_stays WHERE user_id = $1 AND unit_id = $2 AND status IN ('held', 'confirmed', 'checked_in') AND check_out >= CURRENT_DATE ORDER BY check_in ASC LIMIT 1000`, [u.user_id, u.id]),
    query<{ id: string; a: string; b: string | null }>(`SELECT id, start_date::text AS a, end_date::text AS b FROM prop_leases WHERE user_id = $1 AND unit_id = $2 AND status IN ('out_for_signature', 'signed', 'active', 'notice') AND (end_date IS NULL OR end_date >= CURRENT_DATE) LIMIT 100`, [u.user_id, u.id]),
    // Imported blocks stay out: sending them on would echo every booking between sites.
    query<{ id: string; a: string; b: string }>(`SELECT id, starts_on::text AS a, ends_on::text AS b FROM prop_blocks WHERE user_id = $1 AND unit_id = $2 AND feed_id IS NULL AND ends_on >= CURRENT_DATE LIMIT 1000`, [u.user_id, u.id]),
  ]);
  const far = addDays(ymd(new Date()), 730);
  const day = (d: string) => d.replace(/-/g, "");
  const ranges = [...stays.map((s) => ({ id: `stay-${s.id}`, a: s.a, b: s.b })), ...leases.map((l) => ({ id: `lease-${l.id}`, a: l.a, b: l.b ? addDays(l.b, 1) : far })), ...blocks.map((b) => ({ id: `block-${b.id}`, a: b.a, b: b.b }))];
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//KernelHub//Stays//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${escapeIcsText(u.name)}`];
  for (const r of ranges) lines.push("BEGIN:VEVENT", `UID:${r.id}@kernelhub.app`, `DTSTAMP:${icsDate(new Date())}`, `DTSTART;VALUE=DATE:${day(r.a)}`, `DTEND;VALUE=DATE:${day(r.b)}`, "SUMMARY:Not available", "END:VEVENT");
  lines.push("END:VCALENDAR");
  return { body: lines.map(foldLine).join("\r\n") + "\r\n", unit: u.name };
}

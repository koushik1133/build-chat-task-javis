/**
 * The part of `./pure` that screens import. No zod here, so it stays out of browser bundles; `./pure` re-exports
 * all of it, so server code is unchanged.
 */
import type { EventKind, EventStatus, TicketStatus, EventDTO } from "./pure";

export const EVENT_KINDS = ["conference", "workshop", "concert", "meetup", "webinar", "other"] as const;
export const EVENT_KIND_LABEL: Record<EventKind, string> = { conference: "Conference", workshop: "Workshop", concert: "Concert", meetup: "Meetup", webinar: "Webinar", other: "Event" };
export const EVENT_STATUS_LABEL: Record<EventStatus, string> = { draft: "Draft", published: "On sale", cancelled: "Cancelled", completed: "Completed" };
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = { valid: "Valid", checked_in: "Checked in", refunded: "Refunded", transferred: "Transferred", void: "Void" };
export function formatTicketCode(code: string): string {
  return code.length === 10 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}
/** SVG polyline points for a sparkline in a w×h box. */
export function sparklinePoints(values: readonly number[], w = 120, h = 28): string {
  if (values.length === 0) return "";
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? w / (values.length - 1) : 0;
  return values.map((v, i) => `${Math.round(i * step * 10) / 10},${Math.round((h - (v / max) * (h - 2) - 1) * 10) / 10}`).join(" ");
}
const EN_LOCATION_LABELS = { online: "Online", placeAndOnline: (place: string) => `${place} + online`, hybrid: "Online + in person", tba: "Venue to be announced" };
export function eventLocationText(e: Pick<EventDTO, "location_kind" | "venue_name" | "venue_address">, labels: typeof EN_LOCATION_LABELS = EN_LOCATION_LABELS): string {
  if (e.location_kind === "online") return labels.online;
  const place = [e.venue_name, e.venue_address].filter(Boolean).join(", ");
  return e.location_kind === "hybrid" ? (place ? labels.placeAndOnline(place) : labels.hybrid) : place || labels.tba;
}
/** Human date range in the event's time zone. */
export function formatEventWhen(e: Pick<EventDTO, "starts_at" | "ends_at" | "timezone">, locale = "en-US"): string {
  const tz = e.timezone || "UTC";
  try {
    const start = new Date(e.starts_at);
    const end = new Date(e.ends_at);
    const day = (d: Date) => d.toLocaleDateString(locale, { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric" });
    const time = (d: Date) => d.toLocaleTimeString(locale, { timeZone: tz, hour: "numeric", minute: "2-digit" });
    const sameDay = day(start) === day(end);
    return sameDay ? `${day(start)}, ${time(start)} – ${time(end)} (${tz})` : `${day(start)} ${time(start)} – ${day(end)} ${time(end)} (${tz})`;
  } catch {
    return `${e.starts_at} – ${e.ends_at}`;
  }
}
/* ── wall-clock ↔ UTC in an IANA zone (for datetime-local inputs) ──────── */

function zoneParts(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute) };
}
/** "YYYY-MM-DDTHH:mm" as seen on a wall clock in `tz`. */
export function utcToZonedInput(iso: string, tz: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const p = zoneParts(ms, tz);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.y}-${two(p.mo)}-${two(p.d)}T${two(p.h)}:${two(p.mi)}`;
}
/** Wall-clock "YYYY-MM-DDTHH:mm" in `tz` → ISO UTC (two-pass offset correction handles DST edges). */
export function zonedInputToUtc(local: string, tz: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const want = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = zoneParts(guess, tz);
    const seen = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    guess += want - seen;
  }
  return new Date(guess).toISOString();
}

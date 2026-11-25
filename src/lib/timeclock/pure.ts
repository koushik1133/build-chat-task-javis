/** Time clock rules with no database: location check, break and fix arithmetic, name masking. Safe for client components. */

export const LOCATION_MODES = ["off", "flag", "require"] as const;
export type LocationMode = (typeof LOCATION_MODES)[number];

export interface ClockSite {
  label: string;
  lat: number;
  lng: number;
  radius_m: number;
}

export interface LocationFix {
  lat: number;
  lng: number;
  /** Reported accuracy in metres. */
  accuracy?: number | null;
}

/** What is stored about a location check. Coordinates are used once and thrown away. */
export interface LocationOutcome {
  result: "inside" | "outside" | "not_shared";
  site: string | null;
  /** Distance to the nearest site, rounded up to 50 m; null when not shared or no site is set. */
  distance_m: number | null;
}

export const MAX_SITES = 50;
export const MAX_ACCURACY_ALLOWANCE_M = 150;
export const MAX_FIX_HOURS = 24;

export const DEFAULT_LOCATION_NOTICE =
  "Your employer checks whether you are at a work site when you clock in or out. Your position is compared once with the work sites, and only the result (at the site or not, and roughly how far) is saved. Your position is not tracked and the coordinates are not stored. You can say no.";

const EARTH_M = 6_371_000;

export function distanceMetres(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compare a reading with the sites. A poor reading may extend the radius, but only up to a fixed allowance. */
export function evaluateLocation(fix: LocationFix | null | undefined, sites: readonly ClockSite[]): LocationOutcome {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) || Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) return { result: "not_shared", site: null, distance_m: null };
  let best: { site: ClockSite; d: number } | null = null;
  for (const s of sites) {
    const d = distanceMetres(fix.lat, fix.lng, s.lat, s.lng);
    // "Nearest" is measured to the edge, so a large site wins over a small one next door.
    if (!best || d - s.radius_m < best.d - best.site.radius_m) best = { site: s, d };
  }
  if (!best) return { result: "outside", site: null, distance_m: null };
  const allowance = Math.min(MAX_ACCURACY_ALLOWANCE_M, Math.max(0, Number(fix.accuracy) || 0));
  return { result: best.d <= best.site.radius_m + allowance ? "inside" : "outside", site: best.site.label, distance_m: Math.ceil(best.d / 50) * 50 };
}

export type LocationGate = { allow: true } | { allow: false; code: "location_required" | "outside_site" };

/** May this punch go ahead? Only `require` blocks; `flag` records the outcome for the manager. */
export function locationGate(mode: LocationMode, outcome: LocationOutcome): LocationGate {
  if (mode !== "require") return { allow: true };
  if (outcome.result === "not_shared") return { allow: false, code: "location_required" };
  if (outcome.result === "outside") return { allow: false, code: "outside_site" };
  return { allow: true };
}

/** Worked minutes of a punch: the span minus unpaid breaks, never below zero. */
export function netMinutes(clockIn: string | Date, clockOut: string | Date, unpaidBreakMinutes: number): number {
  const span = Math.round((new Date(clockOut).getTime() - new Date(clockIn).getTime()) / 60_000);
  return Math.max(0, span - Math.max(0, Math.round(unpaidBreakMinutes)));
}

export interface FixTimes {
  clock_in: string;
  clock_out: string | null;
}

export type FixProblem = "in_required" | "out_required" | "order" | "too_long" | "future" | "nothing";

/** Check the final times a fix would produce. `existing` is the punch being corrected, if any. */
export function resolveFix(existing: FixTimes | null, asked: { clock_in?: string | null; clock_out?: string | null }, now: Date = new Date()): { ok: true; times: { clock_in: string; clock_out: string } } | { ok: false; problem: FixProblem } {
  if (existing && !asked.clock_in && !asked.clock_out) return { ok: false, problem: "nothing" };
  const clockIn = asked.clock_in ?? existing?.clock_in ?? null;
  const clockOut = asked.clock_out ?? existing?.clock_out ?? null;
  if (!clockIn) return { ok: false, problem: "in_required" };
  if (!clockOut) return { ok: false, problem: "out_required" };
  const a = new Date(clockIn).getTime();
  const b = new Date(clockOut).getTime();
  if (!(b > a)) return { ok: false, problem: "order" };
  if (b - a > MAX_FIX_HOURS * 3_600_000) return { ok: false, problem: "too_long" };
  if (b > now.getTime() + 5 * 60_000) return { ok: false, problem: "future" };
  return { ok: true, times: { clock_in: new Date(a).toISOString(), clock_out: new Date(b).toISOString() } };
}

export const FIX_PROBLEM_TEXT: Record<FixProblem, string> = {
  nothing: "Enter a new clock in or clock out time.",
  in_required: "Enter the clock in time.",
  out_required: "Enter the clock out time.",
  order: "Clock out must be after clock in.",
  too_long: `A shift cannot be longer than ${MAX_FIX_HOURS} hours.`,
  future: "The times cannot be in the future.",
};

/** "Ana Maria Lopez" → "Ana L." for the shared screen. */
export function shortName(full: string): string {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts[0]} ${Array.from(parts[parts.length - 1])[0].toUpperCase()}.`;
}

export interface ClockState {
  staff: { id: string; name: string };
  clocked_in_at: string | null;
  attendance_id: string | null;
  on_break_since: string | null;
  break_minutes: number;
  today_minutes: number;
  pending_fixes: number;
  /** Recent punches of this person (newest first), for picking one to fix. */
  recent: Array<{ id: string; clock_in: string; clock_out: string | null; minutes: number | null }>;
}

export interface ClockPolicy {
  pin_required: boolean;
  location_mode: LocationMode;
  location_notice: string;
  location_consented: boolean;
}

export const KIOSK_ACTIONS = ["status", "clock_in", "clock_out", "break_start", "break_end", "request_fix"] as const;

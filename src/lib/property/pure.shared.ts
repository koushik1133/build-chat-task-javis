/**
 * The part of `./pure` that screens import. No zod here, so it stays out of browser bundles; `./pure` re-exports
 * all of it, so server code is unchanged.
 */
export const PROPERTY_KINDS = ["residential", "commercial", "holiday", "mixed"] as const;
export const UNIT_KINDS = ["apartment", "house", "room", "studio", "cottage", "office", "shop", "storage", "parking", "other"] as const;
export const FREQUENCIES = ["weekly", "monthly"] as const;
export const LATE_FEE_KINDS = ["none", "fixed", "percent"] as const;
export const INSPECTION_KINDS = ["move_in", "move_out", "routine"] as const;
export const CONDITIONS = ["good", "fair", "poor", "damaged", "missing"] as const;
export const MAINTENANCE_CATEGORIES = ["general", "plumbing", "electrical", "heating", "appliance", "structural", "pest", "safety"] as const;
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const BILL_TO = ["owner", "tenant", "business"] as const;
export const CANCELLATION_POLICIES = ["flexible", "moderate", "strict", "non_refundable"] as const;
export const HOUSEKEEPING_STATUSES = ["todo", "in_progress", "done", "inspected"] as const;
export const HIRE_KINDS = ["vehicle", "equipment"] as const;
export const USAGE_UNITS = ["km", "mi", "hours"] as const;
/* ─── dates (calendar days as YYYY-MM-DD, UTC arithmetic) ───────────────── */

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isYmd(v: unknown): v is string {
  if (typeof v !== "string" || !YMD_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export const ymd = (d: Date): string => d.toISOString().slice(0, 10);
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
/** Same day next month(s), clamped to the month's length. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const len = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return ymd(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, len))));
}
export function nightsOf(checkIn: string, checkOut: string): string[] {
  const n = daysBetween(checkIn, checkOut);
  return n > 0 ? Array.from({ length: n }, (_, i) => addDays(checkIn, i)) : [];
}

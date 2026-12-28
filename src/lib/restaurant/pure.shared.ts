/**
 * The part of `./pure` that screens import. No zod here, so it stays out of browser bundles; `./pure` re-exports
 * all of it, so server code is unchanged.
 */
import type { TicketAge } from "./pure";

export const TABLE_STATUSES = ["free", "reserved", "seated", "ordered", "bill", "cleaning"] as const;
export const FULFIL_STATUSES = ["new", "preparing", "ready", "out", "done"] as const;
export const ALLERGENS = ["gluten", "crustaceans", "eggs", "fish", "peanuts", "soy", "milk", "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs"] as const;
export const DIETARY = ["vegetarian", "vegan", "gluten_free", "halal", "kosher", "spicy"] as const;
export const MAX_COURSE = 6;
/* ── bills ───────────────────────────────────────────────────────────────── */

/** Equal parts that add up exactly; the first parts carry the odd cents. */
export function equalParts(totalMinor: number, parts: number): number[] {
  const n = Math.max(1, Math.trunc(parts));
  const base = Math.floor(totalMinor / n);
  const extra = totalMinor - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}
/** The amount still owed after a list of payments, split over the payments still to come. */
export function nextPart(totalMinor: number, parts: number, taken: readonly number[]): number {
  const left = Math.max(0, totalMinor - taken.reduce((s, x) => s + x, 0));
  const remaining = Math.max(1, parts - taken.length);
  return equalParts(left, remaining)[0];
}
export function ticketAge(firedAt: string | Date, now: Date, warnMin: number, lateMin: number): { minutes: number; age: TicketAge } {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(firedAt).getTime()) / 60_000));
  return { minutes, age: minutes >= lateMin ? "late" : minutes >= warnMin ? "warn" : "fresh" };
}

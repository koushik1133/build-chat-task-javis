/**
 * The part of `./pure` that screens import. No zod here, so it stays out of browser bundles; `./pure` re-exports
 * all of it, so server code is unchanged.
 */
import type { ProjectStatus } from "./pure";

export const PROJECT_STATUSES = ["planning", "active", "on_hold", "done", "cancelled"] as const;
export const PROJECT_MEMBER_ROLES = ["lead", "member", "viewer"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
/* ─── Pure math ──────────────────────────────────────────────────────────── */

export const DAY_MS = 86_400_000;
export function addDays(ymdStr: string, n: number): string {
  return new Date(Date.parse(`${ymdStr}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}
/** Whole calendar days from `today` to `due` (negative when past). */
export function daysBetween(today: string, due: string): number {
  return Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
}
/** Pure: week buckets (Monday-start, UTC) covering a timeline range — the Gantt header. */
export function weekBuckets(range: { start: string; end: string }): Array<{ start: string; end: string; label: string; days: number }> {
  const first = new Date(`${range.start}T00:00:00Z`);
  const dow = (first.getUTCDay() + 6) % 7;
  let cursor = addDays(range.start, -dow);
  const out: Array<{ start: string; end: string; label: string; days: number }> = [];
  while (cursor <= range.end) {
    const next = addDays(cursor, 7);
    const s = cursor < range.start ? range.start : cursor;
    const e = addDays(next, -1) > range.end ? range.end : addDays(next, -1);
    const d = new Date(`${cursor}T00:00:00Z`);
    out.push({ start: s, end: e, label: `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}`, days: daysBetween(s, e) + 1 });
    cursor = next;
  }
  return out;
}
export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = { planning: "Planning", active: "Active", on_hold: "On hold", done: "Done", cancelled: "Cancelled" };

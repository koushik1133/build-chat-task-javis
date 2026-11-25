/**
 * Recurrence generator (rrule-lite) — pure.
 *
 * Weekly / fortnightly on chosen weekdays, or monthly on the start date's day of month, bounded by an
 * end date and/or an occurrence count. Occurrences keep their wall-clock time in the given IANA
 * timezone, so a 09:00 class stays at 09:00 across daylight-saving changes.
 */
import { zonedToUtc } from "@/lib/calendar/slots";

export const RECURRENCE_FREQS = ["weekly", "fortnightly", "monthly"] as const;
export type RecurrenceFreq = (typeof RECURRENCE_FREQS)[number];

export interface RecurrenceRule {
  freq: RecurrenceFreq;
  /** 0 = Sunday … 6 = Saturday. Ignored for monthly. Empty = the start date's weekday. */
  weekdays: number[];
  /** First possible date, YYYY-MM-DD in `timezone`. */
  startDate: string;
  /** Minutes from local midnight. */
  startMinute: number;
  durationMinutes: number;
  /** Last possible date (inclusive), YYYY-MM-DD. */
  untilDate?: string | null;
  count?: number | null;
  timezone: string;
}

export interface Occurrence {
  date: string; // YYYY-MM-DD (local)
  start: Date;
  end: Date;
}

/** Hard ceiling so an unbounded rule can never generate without limit. */
export const MAX_OCCURRENCES = 366;
const MAX_SPAN_DAYS = 366 * 2;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseYmd(v: string): { y: number; m: number; d: number } | null {
  const m = YMD.exec(v);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

function ymd(t: Date): string {
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Validation message for a rule, or null when it can be generated. */
export function validateRule(rule: RecurrenceRule): string | null {
  if (!(RECURRENCE_FREQS as readonly string[]).includes(rule.freq)) return "freq must be weekly, fortnightly or monthly";
  if (!parseYmd(rule.startDate)) return "startDate must be YYYY-MM-DD";
  if (rule.untilDate && !parseYmd(rule.untilDate)) return "untilDate must be YYYY-MM-DD";
  if (rule.untilDate && rule.untilDate < rule.startDate) return "untilDate must not be before startDate";
  if (!Number.isInteger(rule.startMinute) || rule.startMinute < 0 || rule.startMinute >= 1440) return "startMinute must be 0-1439";
  if (!Number.isInteger(rule.durationMinutes) || rule.durationMinutes < 5 || rule.durationMinutes > 1440) return "durationMinutes must be 5-1440";
  if (rule.weekdays.some((w) => !Number.isInteger(w) || w < 0 || w > 6)) return "weekdays must be 0-6";
  if (rule.count != null && (!Number.isInteger(rule.count) || rule.count < 1)) return "count must be a positive integer";
  if (!rule.untilDate && rule.count == null) return "a count or an until date is required";
  return null;
}

/** Generate occurrences in order. Invalid rules yield an empty list (call `validateRule` for the reason). */
export function generateOccurrences(rule: RecurrenceRule, max: number = MAX_OCCURRENCES): Occurrence[] {
  if (validateRule(rule)) return [];
  const start = parseYmd(rule.startDate);
  if (!start) return [];
  const limit = Math.min(Math.max(1, max), MAX_OCCURRENCES, rule.count ?? MAX_OCCURRENCES);
  const out: Occurrence[] = [];
  const push = (y: number, m: number, d: number) => {
    const s = zonedToUtc(y, m, d, rule.startMinute, rule.timezone);
    out.push({ date: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, start: s, end: new Date(s.getTime() + rule.durationMinutes * 60_000) });
  };

  if (rule.freq === "monthly") {
    for (let i = 0; out.length < limit && i < 24 * 5; i++) {
      const t = new Date(Date.UTC(start.y, start.m - 1 + i, 1));
      const y = t.getUTCFullYear();
      const m = t.getUTCMonth() + 1;
      // Day 29-31 clamps to the month's last day so the series never skips a month.
      const d = Math.min(start.d, daysInMonth(y, m));
      const date = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      if (rule.untilDate && date > rule.untilDate) break;
      push(y, m, d);
    }
    return out;
  }

  const first = new Date(Date.UTC(start.y, start.m - 1, start.d));
  const days = new Set(rule.weekdays.length > 0 ? rule.weekdays : [first.getUTCDay()]);
  const weekAnchor = first.getUTCDay(); // days since the Sunday that opens the start week
  for (let i = 0; out.length < limit && i < MAX_SPAN_DAYS; i++) {
    const t = new Date(first.getTime() + i * 86_400_000);
    const date = ymd(t);
    if (rule.untilDate && date > rule.untilDate) break;
    if (!days.has(t.getUTCDay())) continue;
    const week = Math.floor((i + weekAnchor) / 7);
    if (rule.freq === "fortnightly" && week % 2 !== 0) continue;
    push(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  return out;
}

import { query } from "@/lib/dsql";
import { wouldClash, zonedParts, type AvailabilityRule, type Interval } from "@/lib/calendar/slots";
import { loadStaffAvailability, type AvailabilityExclude } from "@/lib/scheduling/availability";
import { onShift } from "@/lib/scheduling/engine";
import type { MoveWarning } from "./move-request";

/**
 * What staff are allowed to do when moving a booking, but should be asked about first: blocked time, the assigned
 * person's approved leave, and their off hours. Double-booking is never one of these: it is refused.
 */

/** True when the whole of [start, end) sits inside the weekly opening hours, read in `timezone`. */
export function insideWeeklyHours(rules: readonly AvailabilityRule[], start: Date, end: Date, timezone: string): boolean {
  const p = zonedParts(start, timezone);
  let weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  let at = p.hour * 60 + p.minute;
  let left = Math.round((end.getTime() - start.getTime()) / 60_000);
  while (left > 0) {
    const rule = rules.find((r) => r.weekday === weekday && r.start_minute <= at && r.end_minute > at);
    if (!rule) return false;
    const used = Math.min(left, rule.end_minute - at);
    at += used;
    left -= used;
    if (at >= 1440) {
      at = 0;
      weekday = (weekday + 1) % 7;
    }
  }
  return true;
}

export interface PeopleCheck {
  /** Leave and off hours: allowed once confirmed. */
  warnings: MoveWarning[];
  /** People who already have other work then. */
  busy: Array<{ id: string; name: string }>;
}

/**
 * Leave, off hours and other work for each person over the window. Hours are their shifts when the business publishes
 * a rota, otherwise the calendar's opening hours. Each is read separately: somebody on leave may also be double-booked.
 */
export async function checkPeople(dataId: string, staffIds: readonly string[], start: Date, end: Date, timezone: string, rules: readonly AvailabilityRule[], exclude: AvailabilityExclude): Promise<PeopleCheck> {
  const out: PeopleCheck = { warnings: [], busy: [] };
  if (staffIds.length === 0) return out;
  const window: Interval = { start, end };
  const [people, names] = await Promise.all([
    loadStaffAvailability(dataId, staffIds, start, end, timezone, exclude),
    query<{ id: string; display_name: string }>(`SELECT id, display_name FROM staff_profiles WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, [...new Set(staffIds)]]),
  ]);
  const nameOf = new Map(names.map((n) => [n.id, n.display_name]));
  for (const s of people) {
    const name = nameOf.get(s.id) ?? "The assigned person";
    if (wouldClash(window, s.leave)) out.warnings.push({ code: "on_leave", message: `${name} is on approved leave then.` });
    else if (s.shifts !== null) {
      if (!onShift(window, s.shifts)) out.warnings.push({ code: "off_hours", message: `${name} is not on a shift then.` });
    } else if (rules.length > 0 && !insideWeeklyHours(rules, start, end, timezone)) {
      out.warnings.push({ code: "off_hours", message: `That is outside ${name}'s hours.` });
    }
    if (wouldClash(window, s.busy)) out.busy.push({ id: s.id, name });
  }
  return out;
}

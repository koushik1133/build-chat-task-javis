/** A date or time from the address, as typed, or null when no calendar has it. The database refuses those with an error. */
export function dateOrNull(raw: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].{2,24})?$/.exec(raw ?? "");
  if (!m || m[1] === "0000" || Number.isNaN(Date.parse(raw!))) return null;
  const day = new Date(`${m[1]}-${m[2]}-01T00:00:00Z`);
  day.setUTCDate(Number(m[3]));
  return day.getUTCMonth() + 1 === Number(m[2]) ? raw! : null;
}

export const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD for a day that is on the calendar. The database refuses the others (30 February, year 0) with an error. */
export function isCalendarDate(v: unknown): v is string {
  if (typeof v !== "string" || !DAY_SHAPE.test(v) || v.startsWith("0000")) return false;
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === v;
}

/** Determines if a scheduled automation is due to run right now. */

/** Seconds into the scheduled minute during which `msUntilNextScheduleCheck` still counts it as now. */
export const SCHEDULE_FIRE_WINDOW_SEC = 10;

export type ScheduleRow = {
  schedule_time?: string | null;
  schedule_timezone?: string | null;
  schedule_days?: string | null;
  last_scheduled_date?: string | null;
  /** When the schedule was made: a time that had already passed by then is not caught up. */
  created_at?: string | Date | null;
};

export type LocalNow = {
  date: string;       // YYYY-MM-DD
  time: string;       // HH:MM 24h
  second: number;     // 0–59
  weekday: number;    // 0=Sun … 6=Sat
  weekdayShort: string;
};

export function getLocalNow(timezone: string, d: Date = new Date()): LocalNow {
  const tz = timezone || "UTC";
  const date = d.toLocaleDateString("en-CA", { timeZone: tz });
  const timeParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const hour = timeParts.find(p => p.type === "hour")?.value ?? "00";
  const minute = timeParts.find(p => p.type === "minute")?.value ?? "00";
  const second = parseInt(timeParts.find(p => p.type === "second")?.value ?? "0", 10);
  const weekdayShort = d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short" });
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date,
    time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`,
    second,
    weekday: weekdayMap[weekdayShort] ?? 0,
    weekdayShort,
  };
}

/** The calendar day before, as a LocalNow at the same time of day. */
function dayBefore(local: LocalNow): LocalNow {
  const weekday = (local.weekday + 6) % 7;
  return {
    ...local,
    date: new Date(Date.parse(`${local.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10),
    weekday,
    weekdayShort: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][weekday],
  };
}

/** Local date of the most recent moment `time` came round: today once it has passed, otherwise yesterday. */
export function latestOccurrenceDate(time: string, local: LocalNow): string {
  return timeToMinutes(local.time) >= timeToMinutes(time) ? local.date : dayBefore(local).date;
}

/**
 * The local date of the run that is due, or null. The worker may come round minutes or hours late, so the most
 * recent scheduled moment, today's or yesterday's, counts until the next one replaces it: a missed run happens once,
 * late, and older misses are dropped. Store the returned date in `last_scheduled_date` when claiming.
 */
export function dueScheduleDate(row: ScheduleRow, now?: LocalNow): string | null {
  const scheduleTime = normalizeTime(row.schedule_time?.trim() ?? "");
  if (!scheduleTime) return null;

  const tz = row.schedule_timezone ?? "UTC";
  const local = now ?? getLocalNow(tz);
  const last = row.last_scheduled_date || null;
  if (last === local.date) return null;

  // On a day the schedule skips, yesterday's run may still be owed (a Friday run when the worker comes on Saturday).
  const passed = timeToMinutes(local.time) >= timeToMinutes(scheduleTime);
  const today = passed && dayMatches(row.schedule_days, local);
  const day = today ? local : dayBefore(local);
  if (!dayMatches(row.schedule_days, day)) return null;
  if (!today && last && last >= day.date) return null;

  const made = row.created_at ? new Date(row.created_at) : null;
  if (made && !Number.isNaN(made.getTime())) {
    const madeLocal = getLocalNow(tz, made);
    if (`${madeLocal.date} ${madeLocal.time}` > `${day.date} ${scheduleTime}`) return null;
  } else if (!today && !last) {
    return null; // nothing shows the schedule existed yesterday
  }
  return day.date;
}

export function isScheduleDue(row: ScheduleRow, now?: LocalNow): boolean {
  return dueScheduleDate(row, now) !== null;
}

export function msUntilNextScheduleCheck(timezone: string, scheduleTime: string): number {
  const local = getLocalNow(timezone);
  const schedMin = timeToMinutes(normalizeTime(scheduleTime));
  const nowMin = timeToMinutes(local.time);
  let deltaMin = schedMin - nowMin;
  if (deltaMin < 0) deltaMin += 24 * 60;
  if (deltaMin === 0 && local.second >= SCHEDULE_FIRE_WINDOW_SEC) deltaMin = 24 * 60;
  const deltaSec = deltaMin * 60 - local.second;
  return Math.max(100, deltaSec * 1000);
}

function dayMatches(days: string | null | undefined, local: LocalNow): boolean {
  const d = days ?? "daily";
  if (d === "weekdays") return local.weekday >= 1 && local.weekday <= 5;
  const dayKeys = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  if (dayKeys.includes(d)) return local.weekdayShort.toLowerCase().slice(0, 3) === d;
  return true;
}

function normalizeTime(t: string): string {
  if (!t) return "";
  const [h, m] = t.split(":");
  return `${(h ?? "0").padStart(2, "0")}:${(m ?? "0").padStart(2, "0")}`;
}

function timeToMinutes(t: string): number {
  const [h, m] = normalizeTime(t).split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export const TIMEZONE_OPTIONS = [
  { value: "America/New_York", label: "Eastern (US)" },
  { value: "America/Chicago", label: "Central (US)" },
  { value: "America/Denver", label: "Mountain (US)" },
  { value: "America/Los_Angeles", label: "Pacific (US)" },
  { value: "Europe/London", label: "London" },
  { value: "Europe/Paris", label: "Paris / CET" },
  { value: "Asia/Kolkata", label: "India (IST)" },
  { value: "Asia/Tokyo", label: "Tokyo" },
  { value: "UTC", label: "UTC" },
];

import { zonedToUtc } from "@/lib/calendar/slots";

/** "2026-03-09" + "18:00" on the clock of `timezone`, as an instant. */
export function sessionStart(date: string, time: string, timezone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return zonedToUtc(y, m, d, hh * 60 + mm, timezone);
}

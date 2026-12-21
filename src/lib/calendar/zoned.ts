/** Wall-clock time in a named timezone <-> instants (pure; used by the calendar's Move form). */

function parts(ms: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const n = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return { y: n("year"), mo: n("month"), d: n("day"), h: n("hour"), mi: n("minute") };
}

/** "2026-03-14" + "09:30" as seen in `timeZone` → the instant. Null for malformed input or an unknown zone. */
export function zonedWallToInstant(date: string, time: string, timeZone: string): Date | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const tm = /^(\d{2}):(\d{2})$/.exec(time);
  if (!dm || !tm) return null;
  const wall = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2]));
  if (Number.isNaN(wall)) return null;
  try {
    let guess = wall;
    // The offset can change across the guess (daylight saving): settle in a few passes.
    for (let i = 0; i < 3; i++) {
      const p = parts(guess, timeZone);
      const shown = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
      const diff = shown - wall;
      if (diff === 0) break;
      guess -= diff;
    }
    return new Date(guess);
  } catch {
    return null;
  }
}

/** The date and time an instant shows in `timeZone`, as `YYYY-MM-DD` and `HH:MM` (form defaults). */
export function instantToZonedWall(iso: string, timeZone: string): { date: string; time: string } {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return { date: "", time: "" };
  try {
    const p = parts(t.getTime(), timeZone);
    const two = (n: number) => String(n).padStart(2, "0");
    return { date: `${p.y}-${two(p.mo)}-${two(p.d)}`, time: `${two(p.h)}:${two(p.mi)}` };
  } catch {
    return { date: t.toISOString().slice(0, 10), time: t.toISOString().slice(11, 16) };
  }
}

import { z } from "zod";
import { isCalendarDate } from "@/lib/date-param";
import { Timestamp } from "@/lib/validation/timestamp";

/**
 * When a tax exemption certificate stops counting. A certificate names a last day, not a moment, and has no time zone.
 * That day is saved as exactly 00:00 UTC and counts to its end everywhere in the United States: until 12:00 UTC on
 * the day after. Any other time (sent through the API) is a moment, and counts until then.
 */

const DAY_MS = 86_400_000;
const END_OF_US_DAY_MS = DAY_MS + DAY_MS / 2;

/** The last valid day as YYYY-MM-DD, or a moment with its zone. */
export const ExemptionExpiry = z.string().transform((v, ctx) => {
  if (isCalendarDate(v)) return v;
  const moment = Timestamp.safeParse(v);
  if (moment.success) {
    // Saved in UTC: the database refuses some offsets, and years outside 1 to 9999, that the check above lets through.
    const at = new Date(moment.data);
    const iso = Number.isNaN(at.getTime()) ? "" : at.toISOString();
    if (/^\d{4}-/.test(iso) && !iso.startsWith("0000")) return iso;
  }
  ctx.addIssue({ code: "custom", message: "Pick a real date" });
  return z.NEVER;
});

/** The value to save for what `ExemptionExpiry` accepted. */
export function storedExpiry(input: string | null | undefined): string | null {
  if (!input) return null;
  return isCalendarDate(input) ? `${input}T00:00:00.000Z` : input;
}

const isWholeDay = (at: Date): boolean => at.getTime() % DAY_MS === 0;

/** What to show for a saved value: the chosen day (YYYY-MM-DD), or the moment. */
export function shownExpiry(saved: string | Date | null): string | null {
  if (saved === null) return null;
  const at = new Date(saved);
  if (Number.isNaN(at.getTime())) return String(saved);
  const iso = at.toISOString();
  return isWholeDay(at) ? iso.slice(0, 10) : iso;
}

/** Whether a certificate with this saved expiry still counts at `when`. No expiry: always. */
export function exemptionCounts(saved: string | Date | null, when: Date): boolean {
  if (!saved) return true;
  const at = new Date(saved);
  return at.getTime() + (isWholeDay(at) ? END_OF_US_DAY_MS : 0) >= when.getTime();
}

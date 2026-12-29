/** Automatic tuition billing: the input rules and the dates of each bill. Client safe, no database. */

import { z } from "zod";
import { rentPeriods, type RentPeriod } from "@/lib/property/pure";
import { LATE_FEE_KINDS } from "@/lib/property/pure.shared";
import { CalendarDate } from "@/lib/validation/calendar-date";

export const TUITION_FREQUENCIES = ["monthly", "weekly"] as const;
export type TuitionFrequency = (typeof TUITION_FREQUENCIES)[number];

/** Bills go out this many days before they are due, like rent. */
export const TUITION_LEAD_DAYS = 7;
/** How far back a first bill may start, so a mistyped year cannot bill someone for years at once. */
export const TUITION_MAX_BACKDATE_DAYS = 62;

export const TuitionInputSchema = z
  .object({
    amount_minor: z.number().int().min(1).max(100_000_000_000),
    frequency: z.enum(TUITION_FREQUENCIES),
    bill_day: z.number().int().min(1).max(28).default(1),
    start_date: CalendarDate,
    late_fee_kind: z.enum(LATE_FEE_KINDS).default("none"),
    late_fee_minor: z.number().int().min(0).max(100_000_000_000).default(0),
    late_fee_bp: z.number().int().min(0).max(5_000).default(0),
    late_grace_days: z.number().int().min(0).max(60).default(5),
    auto_send: z.boolean().default(true),
  })
  .strict();
export type TuitionInput = z.infer<typeof TuitionInputSchema>;

/**
 * The bills of one enrolment up to `through`. `from` and `to` are the enrolment's own first and last day (null
 * for open). A week or month cut short at either end is charged by the day.
 */
export function tuitionPeriods(o: { frequency: TuitionFrequency; billDay: number; amountMinor: number; startDate: string; from: string | null; to: string | null }, through: string): RentPeriod[] {
  const start = o.from && o.from > o.startDate ? o.from : o.startDate;
  if (o.to && o.to < start) return [];
  return rentPeriods({ start_date: start, end_date: o.to, frequency: o.frequency, rent_day: o.billDay, rent_minor: o.amountMinor }, through);
}

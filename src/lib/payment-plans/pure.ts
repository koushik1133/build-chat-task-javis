/** Deposits, payment plans and cards on file: pure rules (client-safe, no database). */

export const RULE_TARGETS = ["booking_type", "quote", "service"] as const;
export type RuleTarget = (typeof RULE_TARGETS)[number];
export const DEPOSIT_MODES = ["none", "percent", "fixed"] as const;
export type DepositMode = (typeof DEPOSIT_MODES)[number];

export const DEPOSIT_STATUSES = ["pending", "held", "applying", "applied", "refunding", "refunded", "forfeited", "cancelled", "expired"] as const;
export type DepositStatus = (typeof DEPOSIT_STATUSES)[number];

export const PLAN_STATUSES = ["proposed", "active", "past_due", "defaulted", "completed", "cancelled"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const PLAN_OPEN_STATUSES: readonly PlanStatus[] = ["proposed", "active", "past_due", "defaulted"];
export const INSTALMENT_STATUSES = ["scheduled", "processing", "failed", "paid", "cancelled"] as const;
export type InstalmentStatus = (typeof INSTALMENT_STATUSES)[number];
export const INTERVAL_UNITS = ["week", "two_weeks", "month"] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];

export const DAY_MS = 86_400_000;
/** Days after a due date on which a declined instalment is tried again. */
export const PLAN_RETRY_DAYS: readonly number[] = [1, 3, 7];
/** A reminder goes out this many days before an instalment is due. */
export const PLAN_REMINDER_DAYS = 3;

export interface DepositTerms {
  deposit_mode: DepositMode;
  percent_bp: number | null;
  amount_minor: number | null;
}

/** Deposit for a price. Never more than the price (when one is known) and never negative. */
export function depositAmount(rule: DepositTerms, baseMinor: number | null): number {
  if (rule.deposit_mode === "fixed") {
    const fixed = Math.max(0, Math.trunc(rule.amount_minor ?? 0));
    return baseMinor !== null && baseMinor > 0 ? Math.min(fixed, baseMinor) : fixed;
  }
  if (rule.deposit_mode === "percent" && baseMinor !== null && baseMinor > 0) {
    const bp = Math.min(Math.max(Math.trunc(rule.percent_bp ?? 0), 0), 10_000);
    return Math.min(Math.floor((baseMinor * bp) / 10_000 + 0.5), baseMinor);
  }
  return 0;
}

/** Split `total` into `count` whole-unit parts that add up exactly; any remainder lands on the first parts. */
export function splitAmount(totalMinor: number, count: number): number[] {
  if (!Number.isInteger(totalMinor) || totalMinor <= 0) throw new Error("total must be a positive integer");
  if (!Number.isInteger(count) || count < 1) throw new Error("count must be a positive integer");
  if (count > totalMinor) throw new Error("too many payments for this amount");
  const base = Math.floor(totalMinor / count);
  const extra = totalMinor - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

function addMonthsClamped(d: Date, months: number): Date {
  const out = new Date(d.getTime());
  const day = d.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

/** Due dates from the first one. Month steps are anchored on the first day (31 Jan, 28 Feb, 31 Mar). */
export function dueDates(first: Date, unit: IntervalUnit, count: number): Date[] {
  return Array.from({ length: count }, (_, i) =>
    unit === "month" ? addMonthsClamped(first, i) : new Date(first.getTime() + i * (unit === "week" ? 7 : 14) * DAY_MS)
  );
}

/** What can still be moved out of a deposit. */
export function depositRemaining(d: { amount_minor: number; applied_minor: number; refunded_minor: number; forfeited_minor: number }): number {
  return Math.max(0, d.amount_minor - d.applied_minor - d.refunded_minor - d.forfeited_minor);
}

export type CancelOutcome = "refund" | "forfeit";

/**
 * What happens to a held deposit when a booking ends early. The business cancelling always refunds.
 * A customer gets it back when the deposit is refundable and they are outside the cutoff; a no show never does.
 */
export function cancellationOutcome(
  d: { refundable: boolean; cutoff_hours: number },
  by: "customer" | "business" | "no_show",
  startsAt: Date | null,
  now: Date
): CancelOutcome {
  if (by === "business") return "refund";
  if (by === "no_show" || !d.refundable) return "forfeit";
  if (!startsAt) return "refund";
  return startsAt.getTime() - now.getTime() >= d.cutoff_hours * 3_600_000 ? "refund" : "forfeit";
}

/** Amount to collect for instalment `seq` (1-based): what it still owes, never more than its own size or what the invoice owes. */
export function instalmentCharge(amounts: readonly number[], seq: number, paidSoFarMinor: number, outstandingMinor: number): number {
  const cumulative = amounts.slice(0, seq).reduce((a, b) => a + b, 0);
  const owed = cumulative - Math.max(0, paidSoFarMinor);
  return Math.max(0, Math.min(amounts[seq - 1] ?? 0, owed, outstandingMinor));
}

/** What each instalment still asks for, in order. A credit on the invoice comes off the last ones. */
export function instalmentsDue(amounts: readonly number[], paidSoFarMinor: number, outstandingMinor: number): number[] {
  let left = Math.max(0, outstandingMinor);
  return amounts.map((_, i) => {
    const due = instalmentCharge(amounts, i + 1, paidSoFarMinor, left);
    left -= due;
    return due;
  });
}

/** How many leading instalments got any of a paid amount. Once nothing is left to pay these are the ones that were paid. */
export function reachedCount(amounts: readonly number[], paidMinor: number): number {
  let sum = 0;
  let n = 0;
  for (const a of amounts) {
    if (paidMinor <= sum) break;
    sum += a;
    n++;
  }
  return n;
}

/** How many leading instalments a paid amount fully covers. */
export function coveredCount(amounts: readonly number[], paidMinor: number): number {
  let sum = 0;
  let n = 0;
  for (const a of amounts) {
    sum += a;
    if (paidMinor < sum) break;
    n++;
  }
  return n;
}

/** Next retry after the `attempts`-th failure, or null when the schedule is used up. */
export function nextRetryAt(dueAt: Date, attempts: number, now: Date): Date | null {
  const day = PLAN_RETRY_DAYS[attempts - 1];
  if (day === undefined) return null;
  return new Date(Math.max(dueAt.getTime() + day * DAY_MS, now.getTime() + 12 * 3_600_000));
}

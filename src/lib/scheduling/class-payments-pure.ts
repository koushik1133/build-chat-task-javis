/** Paying for classes online: the two decisions that need no database. */

import { cancellationOutcome } from "@/lib/payment-plans/pure";
import type { CancelActor } from "./cancel-rules";

/** The shortest time an unpaid place is held, so a late booking can still be paid for. */
const MIN_HOLD_MS = 10 * 60_000;

/** When an unpaid place is given back: after the hold time, or at the start of the class if that is sooner. */
export function holdExpiry(now: Date, startsAt: Date, holdMinutes: number): Date {
  const wanted = now.getTime() + Math.max(0, holdMinutes) * 60_000;
  return new Date(Math.max(now.getTime() + MIN_HOLD_MS, Math.min(wanted, startsAt.getTime())));
}

/**
 * Does the money go back when a paid place is cancelled? `mayRefund` is the class's own cancel decision (false
 * for staff cancelling after the start without a reason). A customer also has to be inside the refund rule.
 */
export function classMoneyBack(o: { actor: CancelActor; mayRefund: boolean; refundable: boolean; cutoffHours: number; startsAt: Date; now: Date }): boolean {
  if (!o.mayRefund) return false;
  if (o.actor !== "customer") return true;
  return cancellationOutcome({ refundable: o.refundable, cutoff_hours: o.cutoffHours }, "customer", o.startsAt, o.now) === "refund";
}

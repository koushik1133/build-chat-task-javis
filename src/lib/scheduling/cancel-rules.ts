/**
 * Who may cancel a class seat, and whether the credit goes back. Pure: shared by the customer's cancel link,
 * staff and the assistant (all through `cancelSeat`), so the rule lives in one place.
 *
 *  - The customer (emailed link) may cancel only a booked seat of a class that has not started. A seat that was
 *    attended or marked no-show is closed to them, and so is a class that has started or ended.
 *  - Staff may cancel at any time. Before the class starts the credit goes back. After it started the credit is
 *    kept unless staff give a reason, which is the record that they chose to give it back.
 *  - The system (a cancelled session, a failed booking) always gives the credit back.
 */

export type CancelActor = "customer" | "staff" | "system";

export interface CancelFacts {
  actor: CancelActor;
  seatStatus: string;
  sessionStatus: string;
  startsAt: string | Date;
  now: Date;
  reason?: string | null;
}

export type CancelDecision =
  | { ok: true; /** Nothing to do: the seat is already cancelled, or staff cannot undo an attended seat here. */ noop: boolean; refundCredit: boolean }
  | { ok: false; code: "class_started" | "seat_closed"; message: string; status: number };

export function cancelDecision(f: CancelFacts): CancelDecision {
  if (f.seatStatus === "cancelled") return { ok: true, noop: true, refundCredit: false };
  const started = new Date(f.startsAt).getTime() <= f.now.getTime() || f.sessionStatus === "completed";
  if (f.actor === "customer") {
    if (f.seatStatus !== "booked") return { ok: false, code: "seat_closed", message: "This booking can no longer be cancelled online. Please contact the organiser.", status: 409 };
    if (started) return { ok: false, code: "class_started", message: "This class has already started, so the booking can no longer be cancelled online. Please contact the organiser.", status: 409 };
    return { ok: true, noop: false, refundCredit: true };
  }
  if (f.seatStatus !== "booked") return { ok: true, noop: true, refundCredit: false };
  if (f.actor === "system") return { ok: true, noop: false, refundCredit: true };
  if (!started) return { ok: true, noop: false, refundCredit: true };
  return { ok: true, noop: false, refundCredit: Boolean(f.reason && f.reason.trim().length > 0) };
}

import { z } from "zod";

/** The ways a payment taken outside the payment provider can be made, and the form of the request that records one. Client safe. */

export const MANUAL_METHODS = ["cash", "bank_transfer", "cheque", "card_machine", "upi", "other"] as const;
export type ManualMethod = (typeof MANUAL_METHODS)[number];

export const MANUAL_METHOD_LABELS: Record<ManualMethod, string> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  card_machine: "Card machine",
  upi: "UPI",
  other: "Other",
};

/**
 * What the books call the payment: money in hand or in the bank account, not a payment gateway's clearing account
 * (see ledger `cashAccountFor`). The person's own choice is kept in `method`.
 */
export function providerForMethod(method: ManualMethod): "cash" | "bank" | "manual" {
  if (method === "cash") return "cash";
  if (method === "bank_transfer") return "bank";
  return "manual";
}

export const ManualPaymentSchema = z
  .object({
    /** Minor units of the invoice's currency. */
    amount_minor: z.number().int().positive().max(1_000_000_000_000),
    method: z.enum(MANUAL_METHODS),
    /** The day the money came in, YYYY-MM-DD. Blank = today. */
    paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD").optional(),
    /** Cheque number, bank reference, anything the person wants to find it by. */
    reference: z.string().trim().max(120).nullable().optional(),
    /** One value per time the form is opened: a double click or a retry records the payment once. */
    idempotency_key: z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/, "Letters, digits, - and _ only").optional(),
    /** `false`: do not email the customer a receipt. */
    send_receipt: z.boolean().optional(),
  })
  .strict();
export type ManualPaymentInput = z.infer<typeof ManualPaymentSchema>;

/** The moment to store for a payment dated `YYYY-MM-DD`: now for today, noon UTC for another day (never in the future). */
export function paymentMoment(paidOn: string | undefined, now: Date = new Date()): Date | null {
  if (!paidOn) return null;
  const day = new Date(`${paidOn}T12:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== paidOn) throw new Error("That date is not valid");
  // A day ahead is allowed: the person's today can be a day ahead of the server's.
  if (day.getTime() > now.getTime() + 36 * 3_600_000) throw new Error("The payment date cannot be in the future");
  if (paidOn === now.toISOString().slice(0, 10)) return null;
  return day;
}


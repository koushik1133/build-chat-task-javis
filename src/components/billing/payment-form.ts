import { fmtMoney } from "@/lib/money/format";
import { parseMinor } from "@/lib/money/minor";

/** The pure parts of the record-payment form, kept apart from the screen so they can be tested. */

export interface PayableInvoice {
  id: string;
  number: string;
  currency: string;
  total_minor: number;
  paid_minor: number;
  outstanding_minor: number;
  contact_name: string | null;
  contact_email: string | null;
}

/** The form's own checks: amount between zero and the balance. Returns the amount in minor units, or an error to show. */
export function checkPaymentAmount(text: string, currency: string, outstanding: number): { minor: number; error: string | null } {
  if (text.trim() === "" || !Number.isFinite(Number(text))) return { minor: 0, error: "Enter the amount received." };
  const minor = parseMinor(text, currency);
  if (minor === null) return { minor: 0, error: `Enter a positive amount with no more decimals than ${currency} has.` };
  if (minor <= 0) return { minor, error: `Enter more than ${fmtMoney(0, currency)}.` };
  if (minor > outstanding) return { minor, error: `That is more than the balance. Enter at most ${fmtMoney(outstanding, currency)}.` };
  return { minor, error: null };
}

/**
 * What to say once the server has answered. A repeat of a submission that had already got through records nothing, and
 * the amount now in the box may not be the one that was recorded, so it is not named. The balance is the server's.
 */
export function paymentNotice(invoice: Pick<PayableInvoice, "number" | "currency" | "outstanding_minor">, amountMinor: number, r: { duplicate: boolean; invoice?: { outstanding_minor: number } }): string {
  const rest = r.invoice?.outstanding_minor ?? Math.max(0, invoice.outstanding_minor - amountMinor);
  const owed = rest === 0 ? "It is paid in full." : `${fmtMoney(rest, invoice.currency)} is still owed.`;
  return r.duplicate
    ? `That payment on ${invoice.number} had already been recorded, so nothing more was added. ${owed} Open Payments to see it.`
    : `Recorded ${fmtMoney(amountMinor, invoice.currency)} on ${invoice.number}. ${owed}`;
}

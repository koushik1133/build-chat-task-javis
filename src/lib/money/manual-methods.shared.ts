/**
 * The part of `./manual-methods` that screens import. No zod here, so it stays out of browser bundles; `./manual-methods` re-exports
 * all of it, so server code is unchanged.
 */
import type { ManualMethod } from "./manual-methods";

export const MANUAL_METHODS = ["cash", "bank_transfer", "cheque", "card_machine", "upi", "other"] as const;
export const MANUAL_METHOD_LABELS: Record<ManualMethod, string> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  card_machine: "Card machine",
  upi: "UPI",
  other: "Other",
};

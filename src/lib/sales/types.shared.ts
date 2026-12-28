/**
 * The part of `./types` that screens import. No zod here, so it stays out of browser bundles; `./types` re-exports
 * all of it, so server code is unchanged.
 */
import { minorDigitsFor } from "@/lib/i18n/format";
import type { LostReason } from "./types";

/* ---------- pipelines ---------- */

export const STAGE_KINDS = ["open", "won", "lost"] as const;
export const LOST_REASONS = ["price", "competitor", "timing", "no_response", "no_budget", "not_a_fit", "duplicate", "other"] as const;
export const LOST_REASON_LABELS: Record<LostReason, string> = {
  price: "Price",
  competitor: "Chose someone else",
  timing: "Timing",
  no_response: "No response",
  no_budget: "No budget",
  not_a_fit: "Not a fit",
  duplicate: "Duplicate",
  other: "Other",
};
export const ACTIVITY_KINDS = ["note", "call", "email", "meeting", "todo"] as const;
/** Keeps value × probability and every sum well inside exact integers. */
export const MAX_VALUE_MINOR = 1_000_000_000_000;
/* ---------- lead scoring ---------- */

export const FIT_FIELDS = ["email_domain", "phone", "company", "role", "lifecycle", "tag", "language"] as const;
export const FIT_OPS = ["is", "is_not", "contains", "set", "not_set"] as const;
export const ACTIVITY_SIGNALS = ["form_submitted", "booking_made", "booking_no_show", "quote_accepted", "quote_declined", "invoice_paid", "email_opened", "email_clicked", "message_received", "ticket_opened", "activity_logged", "unsubscribed"] as const;
export const DEFAULT_OPEN_MESSAGE = "Hi, this is {business}. Sorry we missed your call. How can we help? Reply here. Reply STOP to opt out.";
export const DEFAULT_CLOSED_MESSAGE = "Hi, this is {business}. Sorry we missed your call. We are closed right now and will get back to you when we open. Reply here with how we can help. Reply STOP to opt out.";
/* ---------- money text ---------- */

/** "1250.5" → minor units of that currency; null when it is not a positive amount. */
export function parseAmount(text: string, currency: string): number | null {
  const n = Number(text.replace(/[,\s]/g, ""));
  if (!text.trim() || !Number.isFinite(n) || n < 0) return null;
  const minor = Math.round(n * 10 ** minorDigitsFor(currency));
  return minor <= MAX_VALUE_MINOR ? minor : null;
}
export function amountText(minor: number, currency: string): string {
  const d = minorDigitsFor(currency);
  return (minor / 10 ** d).toFixed(d);
}

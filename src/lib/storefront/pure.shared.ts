/**
 * The part of `./pure` that screens import. No zod here, so it stays out of browser bundles; `./pure` re-exports
 * all of it, so server code is unchanged.
 */
import type { ShippingAddress, OrderStatus } from "./pure";

export const ORDER_STATUSES = ["pending_payment", "paid", "fulfilled", "cancelled", "refunded"] as const;
export function formatAddress(a: ShippingAddress | null): string {
  if (!a) return "";
  return [a.line1, a.line2, [a.city, a.region, a.postal_code].filter(Boolean).join(" "), a.country].filter((s) => s && s.trim()).join(", ");
}
/* ── labels ─────────────────────────────────────────────────────────────── */

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  pending_payment: "Awaiting payment",
  paid: "Paid",
  fulfilled: "Fulfilled",
  cancelled: "Cancelled",
  refunded: "Refunded",
};

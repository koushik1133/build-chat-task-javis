/**
 * The part of `./types` that screens import. No zod here, so it stays out of browser bundles; `./types` re-exports
 * all of it, so server code is unchanged.
 */
export const SHIPMENT_STATUSES = ["draft", "label_purchased", "in_transit", "out_for_delivery", "delivered", "exception", "returned", "void"] as const;
export const RETURN_STATUSES = ["requested", "approved", "rejected", "label_sent", "received", "refunded", "closed"] as const;

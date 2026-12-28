import { isUndefinedColumn, query, queryOne, withRetry } from "@/lib/dsql";
import { hashToken } from "@/lib/share-tokens";
import { ORDER_HOLD, parseExtra } from "./settings";

/**
 * A shop order that is not paid within the shop's hold time is cancelled. The provider's checkout page for it is set
 * to stop taking payment at the same moment, as far as the provider allows. Money that still arrives late is handled
 * when it arrives, as before.
 */

export interface CheckoutLifetime {
  minSeconds: number;
  maxSeconds: number;
}

/** The wanted moment moved inside what the provider accepts, counted from `now`, in whole seconds. */
export function clampExpiry(wanted: Date, limits: CheckoutLifetime, now: Date): Date {
  const earliest = Math.ceil(now.getTime() / 1000) + limits.minSeconds;
  const latest = Math.floor(now.getTime() / 1000) + limits.maxSeconds;
  return new Date(Math.min(latest, Math.max(earliest, Math.floor(wanted.getTime() / 1000))) * 1000);
}

export interface CheckoutExpiry {
  at: Date;
  /** The provider did not open the checkout: choose again next time. */
  forget(): Promise<void>;
}

function parseSaved(raw: string | null): { key: string; at: Date } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { key?: unknown; at?: unknown };
    const at = new Date(typeof v.at === "string" ? v.at : NaN);
    return typeof v.key === "string" && !Number.isNaN(at.getTime()) ? { key: v.key, at } : null;
  } catch {
    return null;
  }
}

/**
 * Expiry for the checkout about to be opened from a pay link, or null to leave the provider's own: the invoice is not
 * an unpaid shop order, or the value could not be kept. It has to be kept: asking twice for the same checkout with two
 * different expiries is refused by the provider, so the first one chosen is used until it passes.
 */
export async function orderCheckoutExpiry(
  dataId: string,
  input: { invoiceId: string; token: string; amountMinor: number; attempt: number; limits: CheckoutLifetime },
  now = new Date()
): Promise<CheckoutExpiry | null> {
  const order = await queryOne<{ created_at: string | Date }>(`SELECT created_at FROM orders WHERE user_id = $1 AND invoice_id = $2 AND channel IS NULL AND status = 'pending_payment' LIMIT 1`, [dataId, input.invoiceId]).catch((err: unknown) => {
    console.error("[checkout-expiry] order lookup failed:", err);
    return null;
  });
  if (!order) return null;
  const shop = await queryOne<{ settings: string | null }>(`SELECT settings FROM storefronts WHERE user_id = $1`, [dataId]).catch(() => null);
  const minutes = parseExtra(shop?.settings).order_hold_minutes ?? ORDER_HOLD.default;
  const holdEnds = new Date(new Date(order.created_at).getTime() + minutes * 60_000);

  const where = [hashToken(input.token), dataId];
  const read = async (): Promise<{ checkout_expiry: string | null } | null> => queryOne<{ checkout_expiry: string | null }>(`SELECT checkout_expiry FROM payment_links WHERE token_hash = $1 AND user_id = $2`, where);
  const forget = (stored: string) => async (): Promise<void> => {
    await query(`UPDATE payment_links SET checkout_expiry = NULL WHERE token_hash = $1 AND user_id = $2 AND checkout_expiry = $3`, [...where, stored]).catch(() => undefined);
  };
  const key = `${input.attempt}:${input.amountMinor}`;
  try {
    const row = await read();
    if (!row) return null;
    const saved = parseSaved(row.checkout_expiry);
    if (row.checkout_expiry && saved && saved.key === key && saved.at > now) return { at: saved.at, forget: forget(row.checkout_expiry) };
    const chosen = JSON.stringify({ key, at: clampExpiry(holdEnds, input.limits, now).toISOString() });
    // Two presses at once: only one writes, and both use what was written.
    await withRetry(() => query(`UPDATE payment_links SET checkout_expiry = $3 WHERE token_hash = $1 AND user_id = $2 AND checkout_expiry IS NOT DISTINCT FROM $4`, [...where, chosen, row.checkout_expiry]));
    const stored = (await read())?.checkout_expiry ?? null;
    const used = parseSaved(stored);
    return stored && used && used.key === key ? { at: used.at, forget: forget(stored) } : null;
  } catch (err) {
    // A database without the column yet: the checkout still opens, with the provider's own expiry.
    if (!isUndefinedColumn(err)) console.error("[checkout-expiry] not set:", err);
    return null;
  }
}

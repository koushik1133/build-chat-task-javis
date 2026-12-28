import { minorDigitsFor } from "@/lib/i18n/format";
import { PaymentUnsupportedError } from "./errors";

/**
 * Amounts in this app are integers in the currency's own minor unit (`minorDigitsFor`). Providers count
 * differently for some currencies, so every amount passes through here on the way out and back.
 */

const STRIPE_ZERO = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF"]);
const STRIPE_THREE = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
/** Sent with two decimals but only whole units are accepted. */
const STRIPE_WHOLE_ONLY = new Set(["ISK", "UGX"]);
const RAZORPAY_ZERO = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const RAZORPAY_THREE = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
/** Three decimals in ISO 4217 but in neither provider's list: the scale they would use is not documented. */
const UNKNOWN_SCALE = new Set(["IQD", "LYD"]);

export type MinorUnitProvider = "stripe" | "razorpay";

export function providerDigits(provider: MinorUnitProvider, currency: string): number {
  const c = currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(c) || UNKNOWN_SCALE.has(c)) throw new PaymentUnsupportedError("currency_unsupported", `${c} is not supported by the payment provider`);
  const zero = provider === "stripe" ? STRIPE_ZERO : RAZORPAY_ZERO;
  const three = provider === "stripe" ? STRIPE_THREE : RAZORPAY_THREE;
  return zero.has(c) ? 0 : three.has(c) ? 3 : 2;
}

/** Our minor units to the provider's. Throws rather than rounding money. */
export function toProviderMinor(provider: MinorUnitProvider, amountMinor: number, currency: string): number {
  const c = currency.toUpperCase();
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new PaymentUnsupportedError("amount_invalid", "The amount must be more than zero");
  const digits = providerDigits(provider, c);
  const shift = digits - minorDigitsFor(c);
  const scaled = shift >= 0 ? amountMinor * 10 ** shift : amountMinor / 10 ** -shift;
  if (!Number.isSafeInteger(scaled)) throw new PaymentUnsupportedError("amount_precision", `The payment provider does not take that many decimals in ${c}`);
  // Three decimal currencies: the last digit has to be zero. Some two decimal ones take whole units only.
  if (digits === 3 && scaled % 10 !== 0) throw new PaymentUnsupportedError("amount_precision", `Amounts in ${c} must end in 0 in the smallest unit`);
  if (provider === "stripe" && STRIPE_WHOLE_ONLY.has(c) && scaled % 100 !== 0) throw new PaymentUnsupportedError("amount_precision", `Amounts in ${c} must be whole`);
  return scaled;
}

/** The provider's minor units to ours. Rounds down to whole minor units, so a customer is never credited with money that was not paid. */
export function fromProviderMinor(provider: MinorUnitProvider, amount: number, currency: string): number {
  const c = currency.toUpperCase();
  if (!Number.isFinite(amount)) return 0;
  let digits: number;
  try {
    digits = providerDigits(provider, c);
  } catch {
    return Math.trunc(amount);
  }
  const shift = minorDigitsFor(c) - digits;
  return shift >= 0 ? Math.round(amount * 10 ** shift) : Math.floor(amount / 10 ** -shift);
}

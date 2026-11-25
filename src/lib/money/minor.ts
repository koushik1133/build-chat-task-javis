import { majorToMinor, minorDigitsFor, minorToMajor } from "@/lib/i18n/format";

/**
 * Amounts in each currency's own minor units (client-safe): cents for USD, whole yen for JPY, fils for KWD.
 * For two-digit currencies everything here matches the plain "divide by 100" helpers.
 */

/** "1234.50" (no grouping, no symbol) for inputs and exports. Null/undefined gives an empty string. */
export function minorToText(minor: number | null | undefined, currency: string): string {
  return minor === null || minor === undefined ? "" : minorToMajor(minor, currency).toFixed(minorDigitsFor(currency));
}

/** Typed decimal to minor units: null when it is not a number or has more decimals than the currency allows. */
export function parseMinor(text: string, currency: string): number | null {
  const s = text.trim().replace(/,/g, "");
  const digits = minorDigitsFor(currency);
  if (!(digits === 0 ? /^\d+(\.0*)?$/ : new RegExp(`^\\d+(\\.\\d{0,${digits}})?$`)).test(s)) return null;
  return majorToMinor(Number(s), currency);
}

/** Currency text in the viewer's own locale (staff screens). */
export function fmtMinorMoney(minor: number, currency: string): string {
  const digits = minorDigitsFor(currency);
  const major = minorToMajor(minor || 0, currency);
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(major);
  } catch {
    return `${major.toFixed(digits)} ${currency}`;
  }
}

/** "12.50 USD" / "1200 JPY". */
export function minorWithCode(minor: number, currency: string): string {
  return `${minorToText(minor, currency)} ${currency}`;
}

/** Re-express an amount in a different number of minor digits (12.00 as 1200 → 12 with 0 digits), rounding half away from zero. */
export function rescaleMinor(minor: number, fromDigits: number, toDigits: number): number {
  if (fromDigits === toDigits) return minor;
  const v = Math.abs(minor) * 10 ** (toDigits - fromDigits);
  return Math.sign(minor) * Math.floor(Math.round(v * 1e6) / 1e6 + 0.5);
}

/** Amounts written before each module stored real minor units were hundredths of the major unit in every currency. */
export const LEGACY_DIGITS = 2;

/** A stored amount in real minor units. `scale` is the row's amount_scale: NULL means hundredths. */
export function storedMinor(amount: number, currency: string | null | undefined, scale: number | null | undefined): number {
  if (!currency || (scale !== null && scale !== undefined)) return amount;
  return rescaleMinor(amount, LEGACY_DIGITS, minorDigitsFor(currency));
}

/** True when a row still has to be converted before its amounts can be mixed with new ones. */
export function isLegacyScale(currency: string | null | undefined, scale: number | null | undefined): boolean {
  return Boolean(currency) && (scale === null || scale === undefined) && minorDigitsFor(currency as string) !== LEGACY_DIGITS;
}

export { majorToMinor, minorDigitsFor, minorToMajor };

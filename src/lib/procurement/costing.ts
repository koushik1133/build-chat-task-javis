import { computeLineTax, type RoundingMode, type TaxRateLike } from "@/lib/money/tax";
import { fxFactor, minorScale, type FxRateLike } from "@/lib/money/fx";

/**
 * What a unit really cost, in the product's own currency.
 *
 * A purchase order line carries the supplier's price in the supplier's
 * currency, and when the shop enters prices including tax it carries the tax
 * too. Averaging that raw figure into the product cost corrupts margins and
 * cost of goods. The cost of stock is
 *
 *   price per unit, tax taken out (input tax is claimed back, it is not a cost)
 *   -> converted at the organisation's exchange rate into the product currency.
 *
 * Pure and client-safe; the DB-reading wrapper is in receiving.ts.
 */

export interface CostLine {
  qty: number;
  unit_minor: number;
  tax_rate_bp?: number | null;
  tax_rate_id?: string | null;
  tax_rate_ids?: string[] | null;
}

export interface CostOptions {
  /** The shop enters prices including tax. */
  inclusive: boolean;
  rounding?: RoundingMode;
  rates: readonly TaxRateLike[];
}

/** Unit price in the PO currency with recoverable tax taken out (fractional minor units kept for the conversion). */
export function netUnitMinorExact(line: CostLine, opts: CostOptions): number {
  const qty = Number(line.qty);
  if (!(qty > 0)) return Math.max(0, Number(line.unit_minor) || 0);
  if (!opts.inclusive) return Math.max(0, Number(line.unit_minor) || 0);
  // Net of the whole line (so per-line rounding matches the document), spread over its units.
  const lt = computeLineTax({ ...line, qty, unit_minor: Number(line.unit_minor) || 0 }, opts.rates, { inclusive: true, rounding: opts.rounding ?? "per_line" });
  return Math.max(0, lt.net_minor / qty);
}

/** Tax-exclusive unit cost in the PO's own currency, rounded to a minor unit. */
export function netUnitMinor(line: CostLine, opts: CostOptions): number {
  return Math.floor(netUnitMinorExact(line, opts) + 0.5);
}

export class MissingExchangeRateError extends Error {
  readonly code = "MISSING_EXCHANGE_RATE";
  constructor(public readonly from: string, public readonly to: string) {
    super(`No exchange rate from ${from} to ${to}. Add one under Finance, exchange rates, then receive the goods again.`);
    this.name = "MissingExchangeRateError";
  }
}

/** Convert a (possibly fractional) minor-unit amount between currencies with the organisation's rates. */
export function convertCostMinor(amountMinorExact: number, from: string, to: string, rates: readonly FxRateLike[]): number {
  const f = from.toUpperCase();
  const t = to.toUpperCase();
  if (f === t) return Math.floor(amountMinorExact + 0.5);
  const factor = fxFactor(f, t, rates);
  if (factor === null) throw new MissingExchangeRateError(f, t);
  return Math.floor(amountMinorExact * factor * minorScale(f, t) + 0.5);
}

/** Unit cost for the product: tax out, then into the product currency. */
export function productUnitCost(line: CostLine, poCurrency: string, productCurrency: string, opts: CostOptions & { fx: readonly FxRateLike[] }): number {
  return convertCostMinor(netUnitMinorExact(line, opts), poCurrency, productCurrency, opts.fx);
}

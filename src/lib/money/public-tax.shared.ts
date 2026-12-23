/**
 * The tax a public page adds on top of a listed price (pure, client-safe). A page shows the total with tax next to
 * the price, so a visitor is not surprised by a higher invoice. Null means nothing is added: the prices already
 * include tax, or no tax applies.
 */
import { computeTotals, type RoundingMode, type TaxRateLike } from "./tax";

export interface PublicTax {
  rates: TaxRateLike[];
  rounding: RoundingMode;
}

export interface PublicTaxLine {
  qty: number;
  unit_minor: number;
  tax?: PublicTax | null;
}

/** What the lines come to with tax added, rounded the same way an invoice is. */
export function totalWithTax(lines: readonly PublicTaxLine[]): number {
  const rates = new Map<string, TaxRateLike>();
  let rounding: RoundingMode = "per_line";
  const items = lines.map((l) => {
    if (l.tax) {
      rounding = l.tax.rounding;
      for (const r of l.tax.rates) rates.set(r.id, r);
    }
    return { qty: l.qty, unit_minor: l.unit_minor, tax_rate_ids: l.tax?.rates.map((r) => r.id) ?? [] };
  });
  return computeTotals(items, [...rates.values()], { rounding }).total_minor;
}

/** One price with tax, or null when there is nothing to add. */
export function priceWithTax(minor: number | null | undefined, tax: PublicTax | null | undefined): number | null {
  if (!tax || !minor || minor <= 0) return null;
  const total = totalWithTax([{ qty: 1, unit_minor: minor, tax }]);
  return total > minor ? total : null;
}

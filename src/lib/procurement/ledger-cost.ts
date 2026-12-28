import { getBillingSettings } from "@/lib/money/settings";
import { listTaxRates } from "@/lib/money/tax-rates";
import { netUnitMinor, type CostLine } from "./costing";

/**
 * Value of a goods receipt in the books, in the purchase order's own currency.
 *
 * The supplier bill clears goods-received at the NET amount (tax goes to input
 * tax). When prices include tax, the receipt must debit inventory at the same
 * net unit, or a leftover stays on goods-received for ever. The ledger's
 * `syncStockMovement` should use this instead of the raw line price:
 *
 *   unit = await receiptUnitForLedger(dataId, line)
 *
 * Currency conversion into the base currency is done by the journal itself at
 * the entry's rate, so nothing is converted here.
 */
export async function receiptUnitForLedger(dataId: string, line: CostLine): Promise<number> {
  const [rates, billing] = await Promise.all([listTaxRates(dataId, { includeInactive: true }).catch(() => []), getBillingSettings(dataId)]);
  return netUnitMinor(line, { inclusive: billing.prices_include_tax, rounding: billing.tax_rounding, rates });
}

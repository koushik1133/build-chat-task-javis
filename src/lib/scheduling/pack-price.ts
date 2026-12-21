/** Price of a pack with tax, as shown while selling: the same half-up rounding the invoice line uses. */
export function withTax(priceMinor: number, rateBp: number): { tax: number; total: number } {
  const tax = Math.floor((priceMinor * rateBp) / 10_000 + 0.5);
  return { tax, total: priceMinor + tax };
}

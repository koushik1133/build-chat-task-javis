import { fmtMoney } from "./format";

/**
 * Turn a product or service from the catalogue into the fields of a document line: description, price, tax and the
 * link that lets stock follow the sale. Pure, so the same rules are tested without a screen.
 */

export interface CatalogProduct {
  id: string;
  name: string;
  kind?: string;
  unit_price_minor: number;
  currency: string;
  tax_rate_bp: number;
  active?: boolean;
}

export interface CatalogRate {
  id: string;
  rate_bp: number;
  compound?: boolean;
  active?: boolean;
}

export interface LinePatch {
  description: string;
  product_id: string;
  unit_minor?: number;
  tax_rate_bp?: number;
  tax_rate_id?: string | null;
}

export interface CatalogFill {
  patch: LinePatch;
  /** Something the person should know about what was filled in, or null. */
  note: string | null;
}

/**
 * - the price is only copied when the product is priced in the document's currency (a number in another currency is
 *   not the same amount);
 * - with a tax catalogue, a product's tax is matched to a catalogue rate of the same percentage; one that matches
 *   nothing leaves the line's own tax in place and says so;
 * - without a tax catalogue the line takes the product's own percentage.
 */
export function fillFromProduct(p: CatalogProduct, ctx: { currency: string; rates: readonly CatalogRate[] }): CatalogFill {
  const patch: LinePatch = { description: p.name, product_id: p.id };
  const notes: string[] = [];
  if (p.currency.toUpperCase() === ctx.currency.toUpperCase()) patch.unit_minor = p.unit_price_minor;
  else notes.push(`${p.name} is priced in ${p.currency.toUpperCase()} (${fmtMoney(p.unit_price_minor, p.currency)}), so type the price in ${ctx.currency.toUpperCase()}.`);

  const hasCatalogue = ctx.rates.length > 0;
  if (!hasCatalogue) {
    patch.tax_rate_bp = Math.max(0, p.tax_rate_bp || 0);
  } else if (p.tax_rate_bp > 0) {
    const match = ctx.rates.find((r) => r.active !== false && !r.compound && r.rate_bp === p.tax_rate_bp);
    if (match) {
      patch.tax_rate_id = match.id;
      patch.tax_rate_bp = 0;
    } else {
      notes.push(`Its tax of ${p.tax_rate_bp / 100}% is not one of your tax rates, so the line keeps the tax rate it had.`);
    }
  }
  return { patch, note: notes.length > 0 ? notes.join(" ") : null };
}

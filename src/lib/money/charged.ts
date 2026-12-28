/**
 * Working out tax against an invoice that already exists: what is credited later takes the invoice's own tax, not
 * today's. Server only.
 */
import { queryOne } from "@/lib/dsql";
import { getBillingSettings } from "./settings";
import { listTaxRates, resolveDocumentTotals, type DocumentTaxOptions, type DocumentTotals } from "./tax-rates";
import { computeTotals, type TaxBreakdownRow, type TaxRateLike } from "./tax";
import type { LineItem } from "./items";

export interface ChargedInvoice {
  id: string;
  items: LineItem[];
  contact_id: string | null;
  subtotal_minor?: number;
  tax_minor: number;
  total_minor: number;
  tax_breakdown?: TaxBreakdownRow[];
}

/** Works any lines out the way this invoice was worked out. `inclusive`: whether its typed prices already held the tax. */
export type Working = ((items: LineItem[]) => Promise<DocumentTotals>) & { inclusive: boolean };

/** The tax under each rate, so that two workings of the same lines can be compared. */
function taxByRate(rows: readonly TaxBreakdownRow[]): string {
  const out = new Map<string, number>();
  for (const r of rows) out.set(`${r.rate_id ?? ""}:${r.rate_bp}`, (out.get(`${r.rate_id ?? ""}:${r.rate_bp}`) ?? 0) + r.tax_minor);
  return JSON.stringify([...out].filter(([, tax]) => tax !== 0).sort(([a], [b]) => a.localeCompare(b)));
}

function gives(t: DocumentTotals, inv: ChargedInvoice): boolean {
  // No tax charged: any working that adds none will do.
  if (!(inv.tax_minor > 0)) return t.tax_minor === 0;
  if (t.total_minor !== inv.total_minor || t.tax_minor !== inv.tax_minor) return false;
  return !inv.tax_breakdown?.length || taxByRate(t.breakdown) === taxByRate(inv.tax_breakdown);
}

/** The rates as the invoice recorded them, over the current list: a rate changed since keeps its old percentage. */
async function ratesAsCharged(dataId: string, inv: ChargedInvoice): Promise<TaxRateLike[]> {
  const rates = new Map<string, TaxRateLike>((await listTaxRates(dataId, { includeInactive: true }).catch(() => [])).map((r) => [r.id, r]));
  for (const b of inv.tax_breakdown ?? []) if (b.rate_id) rates.set(b.rate_id, { id: b.rate_id, name: b.name, rate_bp: b.rate_bp, compound: b.compound });
  return [...rates.values()];
}

/**
 * How the invoice's lines are worked out so that they give what it charged: today's way, today's way with the place it
 * was taxed for, or the invoice's own recorded rates. Null when none of them does.
 */
export async function chargedWorking(dataId: string, inv: ChargedInvoice): Promise<Working | null> {
  const settings = await getBillingSettings(dataId);
  const tag = (work: (items: LineItem[]) => Promise<DocumentTotals>, inclusive: boolean): Working => Object.assign(work, { inclusive });
  const today = (opts: DocumentTaxOptions): Working => tag((items) => resolveDocumentTotals(dataId, items, opts), settings.prices_include_tax);
  const tryOne = async (working: Working): Promise<Working | null> => (gives(await working(inv.items), inv) ? working : null);
  const plain = await tryOne(today({ contactId: inv.contact_id }));
  if (plain) return plain;
  try {
    const at = await queryOne<{ place_of_supply: string | null; reverse_charge: boolean | null }>(`SELECT place_of_supply, reverse_charge FROM invoices WHERE id = $1 AND user_id = $2`, [inv.id, dataId]).catch(() => null);
    const place = at?.place_of_supply && /^[A-Z]{2}$/.test(at.place_of_supply) ? at.place_of_supply : null;
    if (place || at?.reverse_charge) {
      const there = await tryOne(today({ contactId: inv.contact_id, shipTo: place ? { state: place, country: place } : null, reverseCharge: at?.reverse_charge === true }));
      if (there) return there;
    }
    const rates = await ratesAsCharged(dataId, inv);
    for (const inclusive of [settings.prices_include_tax, !settings.prices_include_tax]) {
      for (const rounding of [settings.tax_rounding, settings.tax_rounding === "per_line" ? ("per_total" as const) : ("per_line" as const)]) {
        const own = await tryOne(tag(async (items) => computeTotals(items, rates, { inclusive, rounding }), inclusive));
        if (own) return own;
      }
    }
  } catch (err) {
    console.error(`[charged] could not rework invoice ${inv.id}:`, err instanceof Error ? err.message : err);
  }
  return null;
}

/**
 * `gross` of an invoice as its share of everything charged: every tax rate gets the same part of its own tax. Used
 * when the invoice's lines cannot be worked out again.
 */
export function shareOfCharge(inv: ChargedInvoice, gross: number, tax = inv.total_minor > 0 ? Math.round((inv.tax_minor * gross) / inv.total_minor) : 0): DocumentTotals {
  const rows = inv.tax_breakdown ?? [];
  const taxes = shareOut(tax, rows.map((r) => r.tax_minor));
  return {
    subtotal_minor: gross - tax,
    tax_minor: tax,
    total_minor: gross,
    breakdown: rows.map((r, i) => ({ ...r, taxable_minor: inv.total_minor > 0 ? Math.round((r.taxable_minor * gross) / inv.total_minor) : 0, tax_minor: taxes[i] })),
  };
}

/** Split `amount` in proportion to `weights`; the parts always add up to it, the odd units going to the largest remainders. */
export function shareOut(amount: number, weights: readonly number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (amount * w) / total);
  const parts = exact.map(Math.floor);
  let left = amount - parts.reduce((s, p) => s + p, 0);
  for (const i of exact.map((e, i) => i).sort((a, b) => exact[b] - parts[b] - (exact[a] - parts[a]))) {
    if (left <= 0) break;
    parts[i] += 1;
    left -= 1;
  }
  return parts;
}

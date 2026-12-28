/**
 * Which tax a public price still has to have added, following the workspace's own settings. It asks the same
 * calculation the invoice uses (for a buyer we know nothing about yet), so the page and the invoice agree.
 */
import { logger } from "@/lib/log/logger";
import { defaultLabourTax } from "./job-invoice";
import type { PublicTax } from "./public-tax.shared";
import { getBillingSettings } from "./settings";
import { resolveDocumentTotals } from "./tax-rates";

/** Large enough that rounding cannot hide a rate. */
const PROBE_MINOR = 1_000_000;

export async function publicTax(dataId: string, line: { tax_rate_id?: string | null; tax_rate_bp?: number | null }): Promise<PublicTax | null> {
  try {
    const settings = await getBillingSettings(dataId);
    if (settings.prices_include_tax) return null;
    const totals = await resolveDocumentTotals(dataId, [{ description: "Price", qty: 1, unit_minor: PROBE_MINOR, tax_rate_bp: line.tax_rate_bp ?? 0, ...(line.tax_rate_id ? { tax_rate_id: line.tax_rate_id } : {}) }]);
    const rates = totals.breakdown.filter((r) => r.tax_minor > 0).map((r) => ({ id: r.rate_id ?? `bp:${r.rate_bp}`, name: r.name, rate_bp: r.rate_bp, compound: r.compound }));
    return rates.length ? { rates, rounding: settings.tax_rounding } : null;
  } catch (err) {
    logger.warn("public price tax lookup failed", { err: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Appointments and classes are billed at the workspace's default tax rate (see booking-invoice). */
export async function publicServiceTax(dataId: string): Promise<PublicTax | null> {
  return publicTax(dataId, await defaultLabourTax(dataId).catch(() => ({ tax_rate_id: null, tax_rate_bp: 0 })));
}

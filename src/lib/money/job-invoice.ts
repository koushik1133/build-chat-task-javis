import { query, queryOne } from "@/lib/dsql";
import { parseOrgSettings } from "@/lib/org-settings";
import { isCurrencyCode } from "@/lib/i18n/format";
import { getWorkspaceCurrency } from "./workspace-currency";
import { listTaxRates } from "./tax-rates";
import { getQuote } from "./quotes";
import { createInvoiceFromQuote, type InvoiceDTO } from "./invoices";
import type { LineItem } from "./items";

/**
 * How a finished field job is priced.
 *
 * - The customer labour rate is its own setting (`organizations.settings.field_labour_rate_minor`, per hour, in
 *   minor units of `field_labour_currency`, default the workspace currency). It is never the staff member's pay rate
 *   (that drives payroll). Unset means "not set": labour is then left off the invoice and the owner is told why.
 * - Tax: with a tax profile the invoice engine re-points every line (see `resolveDocumentTotals`); without one the
 *   labour line carries the workspace's default catalogue tax rate.
 * - A job that came from an accepted quote bills that quote's invoice instead of pricing the job again.
 * - A job made from an appointment with a price charges that price (what the customer saw when booking) plus parts,
 *   not labour by the hour.
 */

export interface JobBillingSettings {
  /** Per hour, minor units of `labour_currency`. Null = no customer labour rate set. */
  labour_rate_minor: number | null;
  labour_currency: string;
}

const MAX_RATE_MINOR = 1_000_000_000;

export async function getJobBillingSettings(dataId: string): Promise<JobBillingSettings> {
  const row = await queryOne<{ settings: string | null }>(`SELECT settings FROM organizations WHERE owner_user_id = $1`, [dataId]).catch(() => null);
  const raw = parseOrgSettings(row?.settings);
  const rate = Number(raw.field_labour_rate_minor);
  const cur = typeof raw.field_labour_currency === "string" && isCurrencyCode(raw.field_labour_currency) ? raw.field_labour_currency.toUpperCase() : null;
  return {
    labour_rate_minor: Number.isFinite(rate) && rate > 0 ? Math.min(Math.floor(rate), MAX_RATE_MINOR) : null,
    labour_currency: cur ?? (await getWorkspaceCurrency(dataId)),
  };
}

export class JobBillingSettingsError extends Error {}

/** Merge the job billing keys into the stored settings (other keys untouched); retries when another write lands first. */
export async function setJobBillingSettings(dataId: string, patch: { labour_rate_minor: number | null; labour_currency?: string | null }): Promise<JobBillingSettings> {
  if (patch.labour_rate_minor !== null && (!Number.isInteger(patch.labour_rate_minor) || patch.labour_rate_minor < 0 || patch.labour_rate_minor > MAX_RATE_MINOR)) {
    throw new JobBillingSettingsError("The labour rate must be a whole number of minor units, zero or more.");
  }
  if (patch.labour_currency != null && !isCurrencyCode(patch.labour_currency)) throw new JobBillingSettingsError("Unknown currency.");
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await queryOne<{ settings: string | null }>(`SELECT settings FROM organizations WHERE owner_user_id = $1`, [dataId]);
    if (!row) throw new JobBillingSettingsError("Workspace not found.");
    const next: Record<string, unknown> = { ...parseOrgSettings(row.settings) };
    if (patch.labour_rate_minor && patch.labour_rate_minor > 0) next.field_labour_rate_minor = patch.labour_rate_minor;
    else delete next.field_labour_rate_minor;
    if (patch.labour_currency) next.field_labour_currency = patch.labour_currency.toUpperCase();
    // Only write over the value we read: a concurrent settings save is never lost.
    const done = await query<{ owner_user_id: string }>(
      `UPDATE organizations SET settings = $2, updated_at = NOW() WHERE owner_user_id = $1 AND settings IS NOT DISTINCT FROM $3::text RETURNING owner_user_id`,
      [dataId, JSON.stringify(next), row.settings]
    );
    if (done[0]) return getJobBillingSettings(dataId);
  }
  throw new JobBillingSettingsError("Settings changed at the same moment. Try again.");
}

/** The workspace's default catalogue tax rate, for the labour line when there is no tax profile. */
export async function defaultLabourTax(dataId: string): Promise<{ tax_rate_id: string | null; tax_rate_bp: number }> {
  const rates = await listTaxRates(dataId).catch(() => []);
  const d = rates.find((r) => r.is_default && r.active);
  return d ? { tax_rate_id: d.id, tax_rate_bp: d.rate_bp } : { tax_rate_id: null, tax_rate_bp: 0 };
}

export interface BillableProduct {
  id: string;
  name: string;
  unit_price_minor: number;
  tax_rate_bp: number;
  currency: string;
}

export interface JobBillInput {
  number: string;
  title: string;
  minutes: number;
  /** Customer rate per hour; 0 or less = not set. */
  rate: { rateMinor: number; currency: string };
  parts: ReadonlyArray<{ product_id: string; qty: number }>;
  products: ReadonlyMap<string, BillableProduct>;
  labourTax: { tax_rate_id: string | null; tax_rate_bp: number };
  fallbackCurrency: string;
  /** The job came from an appointment booked at a set price: that line is charged in place of hourly labour. */
  booked?: { line: LineItem; currency: string | null } | null;
}

export interface JobBill {
  lines: LineItem[];
  currency: string;
  /** Things the owner should know: labour left off, a part that no longer exists. */
  notes: string[];
  /** Set when `lines` is empty: why there is nothing to bill. */
  emptyReason: string | null;
  /** The labour line is on the invoice (false when it was left off: no rate, or another currency). */
  labourBilled: boolean;
}

export function describeMinutes(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

/** Pure: the invoice lines for a finished job, and an honest account of anything left off. */
export function buildJobBill(i: JobBillInput): JobBill {
  const lines: LineItem[] = [];
  const notes: string[] = [];
  for (const p of i.parts) {
    const prod = i.products.get(p.product_id);
    if (!prod) {
      notes.push("A part on this job no longer exists in your products, so it was left off the invoice.");
      continue;
    }
    lines.push({ description: prod.name.slice(0, 500), qty: p.qty, unit_minor: Math.round(prod.unit_price_minor) || 0, tax_rate_bp: Math.round(prod.tax_rate_bp) || 0, product_id: prod.id });
  }
  const partCurrency = lines.length > 0 ? i.products.get(lines[0].product_id ?? "")?.currency : null;
  if (i.booked) {
    const currency = i.booked.currency ?? partCurrency ?? i.fallbackCurrency;
    if (partCurrency && partCurrency.toUpperCase() !== currency.toUpperCase()) {
      notes.push(`Parts were left off: they are priced in ${partCurrency} but the visit was booked in ${currency}. Add them in Billing.`);
      lines.length = 0;
    }
    lines.unshift(i.booked.line);
    notes.push(`Charged at the price the customer booked${i.minutes > 0 ? `; the ${describeMinutes(i.minutes)} of labour is covered by it` : ""}. Add any extra time in Billing before sending.`);
    return { lines, currency, notes, emptyReason: null, labourBilled: true };
  }
  const rateSet = i.rate.rateMinor > 0;
  const currency = partCurrency ?? (rateSet ? i.rate.currency : i.fallbackCurrency);

  let labourNote: string | null = null;
  let labourBilled = false;
  if (i.minutes > 0) {
    if (!rateSet) {
      labourNote = `Labour (${describeMinutes(i.minutes)}) was not billed because no customer labour rate is set. Set one in Dispatch > Billing settings, then generate the invoice again.`;
    } else if (i.rate.currency !== currency) {
      labourNote = `Labour (${describeMinutes(i.minutes)}) was not billed: the labour rate is in ${i.rate.currency} but the parts are priced in ${currency}.`;
    } else {
      const qty = Math.round((i.minutes / 60) * 100) / 100;
      lines.unshift({
        description: `Labour: ${i.title} (${i.number})`.slice(0, 500),
        qty,
        unit_minor: i.rate.rateMinor,
        tax_rate_bp: i.labourTax.tax_rate_bp,
        ...(i.labourTax.tax_rate_id ? { tax_rate_id: i.labourTax.tax_rate_id } : {}),
      });
      labourBilled = true;
    }
  }
  if (labourNote) notes.push(labourNote);

  let emptyReason: string | null = null;
  if (lines.length === 0) {
    emptyReason = labourNote ?? (i.parts.length > 0 ? "Nothing to bill: the parts on this job no longer exist in your products." : "Nothing to bill: no labour time was recorded and no parts were added. Add parts or labour time, or invoice from Billing.");
  }
  return { lines, currency, notes, emptyReason, labourBilled };
}

export type QuoteBilling =
  | { kind: "invoice"; invoice: InvoiceDTO; quoteNumber: string }
  | { kind: "skip"; reason: string }
  | { kind: "none" };

/**
 * The invoice a job's quote already produced. An accepted quote has one (a draft is raised when the customer accepts);
 * if that never happened it is raised now. A void invoice is never returned. A quote that was not accepted is skipped.
 */
export async function quoteInvoiceForJob(dataId: string, quoteId: string | null): Promise<QuoteBilling> {
  if (!quoteId) return { kind: "none" };
  const q = await getQuote(dataId, quoteId);
  if (!q) return { kind: "skip", reason: "The quote on this job no longer exists, so the job was billed from its labour and parts." };
  if (q.status !== "accepted") return { kind: "skip", reason: `Quote ${q.number} has not been accepted, so the job was billed from its labour and parts.` };
  if (q.items.length === 0) return { kind: "skip", reason: `Quote ${q.number} has no line items, so the job was billed from its labour and parts.` };
  const invoice = await createInvoiceFromQuote(dataId, quoteId);
  return { kind: "invoice", invoice, quoteNumber: q.number };
}

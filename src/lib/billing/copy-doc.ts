import { fmtMoney } from "@/lib/money/format";

/**
 * Start a new quote or invoice from an existing one. Pure and client-safe: the screen shows what these return, and
 * nothing is saved until the person presses Create, which goes through the same request as any new document.
 */

export interface CopyLine {
  description: string;
  qty: number;
  unit_minor: number;
  tax_rate_bp: number;
  tax_rate_id?: string | null;
  tax_rate_ids?: string[];
  product_id?: string;
  hsn_sac?: string;
  ledger?: "deposit" | "levy";
}

export interface CopySource {
  number: string;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  currency: string;
  items: readonly CopyLine[];
  notes: string | null;
  /** Quotes only: what the customer agrees to when accepting. */
  terms_text?: string | null;
}

export interface DocCopy {
  from: string;
  customer: { id: string; full_name: string; email: string | null } | null;
  currency: string;
  items: CopyLine[];
  notes: string;
  terms_text: string | null;
  /** What was left out or needs a look, in plain words. */
  remarks: string[];
}

/** "A", "A and B", or "A, B and 3 more". */
function names(list: readonly string[]): string {
  const short = list.map((s) => `“${s.length > 60 ? `${s.slice(0, 59).trimEnd()}…` : s}”`);
  if (short.length > 3) return `${short.slice(0, 2).join(", ")} and ${short.length - 2} more`;
  return short.length < 2 ? short.join("") : `${short.slice(0, -1).join(", ")} and ${short[short.length - 1]}`;
}

/** Only what describes the sale. Deposits, levies and money taken off belong to the original and would be repeated. */
export function copyDoc(source: CopySource): DocCopy {
  const remarks: string[] = [];
  const held = source.items.filter((it) => it.ledger);
  const discounts = source.items.filter((it) => !it.ledger && it.unit_minor < 0);
  const kept = source.items.filter((it) => !it.ledger && it.unit_minor >= 0);
  if (held.length > 0) remarks.push(`Deposits and levies were left out: ${names(held.map((it) => it.description))}.`);
  if (discounts.length > 0) {
    const off = discounts.reduce((sum, it) => sum + Math.floor(it.qty * it.unit_minor + 0.5), 0);
    remarks.push(`Discounts were left out: ${names(discounts.map((it) => it.description))} (${fmtMoney(off, source.currency)}). Apply them again if they still hold.`);
  }
  // How billed work reads on an invoice (see timeLineItem and expenseLineItem).
  if (kept.some((it) => /^(Time|Expense) · /.test(it.description))) remarks.push("Some lines are time or expenses that were already billed. Remove them unless you mean to charge for them again.");
  const customer = source.contact_id && source.contact_name ? { id: source.contact_id, full_name: source.contact_name, email: source.contact_email } : null;
  if (source.contact_id && !customer) remarks.push("The customer is no longer in your contacts. Choose one.");
  return {
    from: source.number,
    customer,
    currency: source.currency,
    items: kept.map((it) => ({
      description: it.description,
      qty: it.qty,
      unit_minor: it.unit_minor,
      tax_rate_bp: it.tax_rate_bp,
      ...(it.tax_rate_id !== undefined ? { tax_rate_id: it.tax_rate_id } : {}),
      ...(it.tax_rate_ids ? { tax_rate_ids: [...it.tax_rate_ids] } : {}),
      ...(it.product_id ? { product_id: it.product_id } : {}),
      ...(it.hsn_sac ? { hsn_sac: it.hsn_sac } : {}),
    })),
    notes: source.notes ?? "",
    terms_text: source.terms_text ?? null,
    remarks,
  };
}

export interface CopyRate {
  id: string;
  name: string;
  active?: boolean;
}
export interface CopyProduct {
  id: string;
  name: string;
  unit_price_minor: number;
  currency: string;
  active?: boolean;
}
/** The workspace's tax rates and the copied products as they are now. A product that is gone is null; one that could not be read is absent. */
export interface CopyCatalogue {
  rates: readonly CopyRate[] | null;
  products: ReadonlyMap<string, CopyProduct | null>;
}

const rateIds = (it: CopyLine): string[] => (it.tax_rate_ids && it.tax_rate_ids.length > 0 ? it.tax_rate_ids : it.tax_rate_id ? [it.tax_rate_id] : []);

export function linkedProductIds(items: readonly CopyLine[]): string[] {
  return [...new Set(items.map((it) => it.product_id).filter((id): id is string => Boolean(id)))];
}

/** Take off tax rates and product links that are no longer there, and say so. Lines that are fine come back as they were. */
export function checkCopiedLines(items: readonly CopyLine[], now: CopyCatalogue): { items: CopyLine[]; remarks: string[] } {
  const remarks: string[] = [];
  const retired = new Map<string, string[]>();
  const gone: string[] = [];
  const byId = new Map((now.rates ?? []).map((r) => [r.id, r]));
  const checked = items.map((it) => {
    let line = it;
    const ids = rateIds(it);
    const usable = now.rates ? ids.filter((id) => byId.has(id) && byId.get(id)?.active !== false) : ids;
    if (usable.length < ids.length) {
      for (const id of ids) {
        if (usable.includes(id)) continue;
        const name = byId.get(id)?.name ?? "";
        retired.set(name, [...(retired.get(name) ?? []), it.description]);
      }
      // The percentage stored on the line only counted when its rate could not be found at all.
      const known = ids.some((id) => byId.has(id));
      line = { ...it, tax_rate_id: usable.length === 1 ? usable[0] : null, tax_rate_bp: known ? 0 : it.tax_rate_bp };
      if (usable.length > 1) line.tax_rate_ids = usable;
      else delete line.tax_rate_ids;
    }
    if (line.product_id && now.products.get(line.product_id) === null) {
      gone.push(line.description);
      line = { ...line };
      delete line.product_id;
    }
    return line;
  });
  for (const [name, lines] of retired) remarks.push(`${name ? `The tax rate “${name}”` : "A tax rate"} is no longer in use, so it was taken off ${names(lines)}. Check the tax on ${lines.length === 1 ? "that line" : "those lines"}.`);
  if (gone.length > 0) remarks.push(`No longer in your price list: ${names(gone)}. ${gone.length === 1 ? "The line was" : "The lines were"} kept as plain text, so stock will not follow.`);
  const off = linkedProductIds(checked).map((id) => now.products.get(id)).filter((p): p is CopyProduct => Boolean(p) && p?.active === false);
  if (off.length > 0) remarks.push(`Switched off in your price list: ${names(off.map((p) => p.name))}. Check that you still sell ${off.length === 1 ? "it" : "them"}.`);
  if (now.rates === null || linkedProductIds(items).some((id) => !now.products.has(id))) remarks.push("Today's tax rates or prices could not all be checked. Look them over before you create this.");
  return { items: checked, remarks };
}

export interface PriceChange {
  product_id: string;
  name: string;
  from_minor: number;
  to_minor: number;
}

/** Lines whose product has another price today. A price in another currency, or none at all, is not a price to move to. */
export function priceChanges(items: readonly CopyLine[], products: CopyCatalogue["products"], currency: string): PriceChange[] {
  const out: PriceChange[] = [];
  for (const it of items) {
    const p = it.product_id ? products.get(it.product_id) : null;
    if (!p || p.active === false || p.unit_price_minor <= 0 || p.currency.toUpperCase() !== currency.toUpperCase() || p.unit_price_minor === it.unit_minor) continue;
    out.push({ product_id: p.id, name: it.description, from_minor: it.unit_minor, to_minor: p.unit_price_minor });
  }
  return out;
}

export function withCurrentPrices<T extends CopyLine>(items: readonly T[], products: CopyCatalogue["products"], currency: string): T[] {
  const to = new Map(priceChanges(items, products, currency).map((c) => [c.product_id, c.to_minor]));
  return items.map((it) => (it.product_id && to.has(it.product_id) ? { ...it, unit_minor: to.get(it.product_id) as number } : it));
}

/** The request that creates a new quote or invoice, copied or not. The server gives it its number and works out the tax. */
export function newDocRequest(
  kind: "quote" | "invoice",
  input: { contactId: string | null; currency: string; items: readonly CopyLine[]; notes: string; date: string; terms: string; termsText?: string | null }
): { path: string; method: "POST"; body: Record<string, unknown> } {
  const body: Record<string, unknown> = { contact_id: input.contactId, currency: input.currency, items: input.items, notes: input.notes || null };
  if (input.date) body[kind === "quote" ? "valid_until" : "due_at"] = new Date(input.date + "T23:59:59").toISOString();
  if (kind === "invoice" && input.terms !== "") body.terms_days = Number(input.terms);
  if (kind === "quote" && input.termsText) body.terms_text = input.termsText;
  return { path: kind === "quote" ? "/api/quotes" : "/api/invoices", method: "POST", body };
}

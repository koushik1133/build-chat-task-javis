import { getLedgerSettings } from "@/lib/ledger/accounts";
import { postRuleEntry } from "@/lib/ledger/journal";
import { queryOne } from "@/lib/dsql";
import { getProductsByIds } from "@/lib/inventory/products";
import type { RuleEntry, RuleLine } from "@/lib/ledger/types";
import { toYmd } from "@/lib/ledger/types";
import { getBillingSettings } from "@/lib/money/settings";
import { computeLineTax } from "@/lib/money/tax";
import { listTaxRates } from "@/lib/money/tax-rates";
import { parsePoLines } from "./purchase-orders";
import type { DebitNoteDTO } from "./debit-notes";

/**
 * Books for a debit note. The goods leaving stock are posted by the existing
 * stock sweep as an `adjust` movement (DR inventory adjustments, CR inventory).
 * The debit note itself reduces what is owed:
 *
 *   DR accounts payable             total credit (tax included)
 *      CR inventory adjustments     the net value of stocked lines  (cancels the adjustment above)
 *      CR purchases                 the net value of other lines
 *      CR input tax                 the tax on the credit
 *
 * Net effect for returned stock: DR payable, CR inventory, CR input tax.
 * Balanced by construction (credits are subtotal + tax = total). Idempotent on
 * the debit note id. Does nothing while bookkeeping is off or the note is dated
 * before the books began.
 */

export interface DebitNoteLedgerLine {
  product_id: string;
  qty: number;
  unit_minor: number;
  stocked: boolean;
  tax_rate_bp?: number;
  tax_rate_id?: string | null;
  tax_rate_ids?: string[];
}

/** Pure: the journal lines for a debit note. Returns null when there is nothing to post. */
export function debitNoteEntry(dn: Pick<DebitNoteDTO, "id" | "number" | "currency" | "subtotal_minor" | "tax_minor" | "total_minor">, stockedNetMinor: number, date: string): RuleEntry | null {
  if (dn.total_minor <= 0) return null;
  const stocked = Math.min(Math.max(Math.round(stockedNetMinor), 0), dn.subtotal_minor);
  const other = dn.subtotal_minor - stocked;
  const memo = `Debit note ${dn.number}`;
  const lines: RuleLine[] = [{ account: "ap", debit: dn.total_minor, credit: 0, memo }];
  if (stocked > 0) lines.push({ account: "inventory_adjustment", debit: 0, credit: stocked, memo: `${memo}: goods returned` });
  if (other > 0) lines.push({ account: "purchases", debit: 0, credit: other, memo });
  if (dn.tax_minor > 0) lines.push({ account: "tax_receivable", debit: 0, credit: dn.tax_minor, memo: "Input tax" });
  return { source_kind: "debit_note", source_id: dn.id, source_event_id: "issue", entry_date: date, currency: dn.currency, memo, lines };
}

/** The net value of the stocked lines of a note, taxed the way the document was (prices with or without tax). */
async function stockedNetMinor(dataId: string, lines: readonly DebitNoteLedgerLine[]): Promise<number> {
  const [rates, billing] = await Promise.all([listTaxRates(dataId, { includeInactive: true }).catch(() => []), getBillingSettings(dataId)]);
  let stockedNet = 0;
  for (const l of lines) {
    if (!l.stocked) continue;
    stockedNet += computeLineTax({ qty: l.qty, unit_minor: l.unit_minor, tax_rate_bp: l.tax_rate_bp, tax_rate_id: l.tax_rate_id, tax_rate_ids: l.tax_rate_ids }, rates, { inclusive: billing.prices_include_tax, rounding: billing.tax_rounding }).net_minor;
  }
  return stockedNet;
}

export async function postDebitNote(dataId: string, dn: DebitNoteDTO, lines: readonly DebitNoteLedgerLine[]): Promise<boolean> {
  const settings = await getLedgerSettings(dataId);
  if (!settings.enabled) return false;
  const date = toYmd(new Date());
  if (settings.start_date && date < settings.start_date) return false;
  const entry = debitNoteEntry(dn, await stockedNetMinor(dataId, lines), date);
  if (!entry) return false;
  const res = await postRuleEntry(dataId, entry);
  return !res.duplicate;
}

/**
 * The entry for a debit note already in the table, for the backfill and the sweep (a note made while bookkeeping
 * was off, or whose posting failed). Dated the day the note was made. Null when there is nothing to post.
 */
export async function debitNoteRuleForId(dataId: string, id: string): Promise<RuleEntry | null> {
  const r = await queryOne<{ id: string; number: string; currency: string; items: string | null; subtotal_minor: string | number; tax_minor: string | number; total_minor: string | number; created_at: string | Date }>(
    `SELECT id, number, currency, items, subtotal_minor, tax_minor, total_minor, created_at FROM supplier_debit_notes WHERE id = $1 AND user_id = $2`,
    [id, dataId]
  );
  if (!r) return null;
  const items = parsePoLines(r.items).filter((l): l is typeof l & { product_id: string } => Boolean(l.product_id));
  const products = await getProductsByIds(dataId, items.map((l) => l.product_id));
  const lines: DebitNoteLedgerLine[] = items.map((l) => ({ product_id: l.product_id, qty: l.qty, unit_minor: l.unit_minor, stocked: Boolean(products.get(l.product_id)?.track_stock), tax_rate_bp: l.tax_rate_bp ?? 0, tax_rate_id: l.tax_rate_id ?? null, tax_rate_ids: l.tax_rate_ids }));
  return debitNoteEntry({ id: r.id, number: r.number, currency: r.currency, subtotal_minor: Number(r.subtotal_minor), tax_minor: Number(r.tax_minor), total_minor: Number(r.total_minor) }, await stockedNetMinor(dataId, lines), toYmd(r.created_at));
}

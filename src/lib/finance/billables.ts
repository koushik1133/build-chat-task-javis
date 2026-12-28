import { query, queryOne, retryDelayMs, transaction, withRetry } from "@/lib/dsql";
import { saveComplianceMeta } from "@/lib/money/compliance-meta";
import { LineItemsSchema, type LineItem } from "@/lib/money/items";
import { getInvoice, type InvoiceDTO } from "@/lib/money/invoices";
import { minorWithCode } from "@/lib/money/minor";
import { resolveDocumentTotals } from "@/lib/money/tax-rates";
import { assertNonNegativeTotal } from "@/lib/money/totals-guard";
import { toExpenseDTO, type ExpenseDTO, type ExpenseRow } from "./expenses";
import { toTimeEntryDTO, type TimeEntryDTO, type TimeEntryRow } from "./time";

/**
 * Turn unbilled expenses and time entries into invoice line items on a draft
 * invoice and mark them invoiced in the same step, so they can't be billed twice.
 */

/** What an invoice holds (LineItemsSchema). Past either one its lines can no longer be read. */
const MAX_INVOICE_LINES = 200;
const MAX_DESCRIPTION = 500;

/** Shorten `text` so that it fits on a line together with `rest`, never cutting an emoji in half. */
function fit(text: string, rest: string): string {
  const room = MAX_DESCRIPTION - rest.length;
  return text.length <= room ? text : `${text.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}

/** Pure: an expense as a line item (billed at cost incl. tax, no extra tax). */
export function expenseLineItem(e: ExpenseDTO): LineItem {
  const what = [e.vendor, e.description].filter(Boolean).join(" — ") || e.category;
  const label = "Expense · ";
  return { description: `${label}${fit(what, label)}`, qty: 1, unit_minor: e.total_minor, tax_rate_bp: 0 };
}

/**
 * Pure: a time entry as a line item. Billed as one line at the entry's exact
 * minute-based value (`value_minor`, the same figure job costing uses) so the
 * invoice total always reconciles with the time cost; the hours and rate are
 * shown in the description. (2-dp hours × rate would drift by a few minor
 * units per line, e.g. 50 min @ 100.00/h → 83.00 instead of 83.33.)
 */
export function timeLineItem(t: TimeEntryDTO): LineItem {
  const hours = Math.round(((t.minutes ?? 0) / 60) * 100) / 100;
  const day = new Date(t.started_at).toISOString().slice(0, 10);
  const label = "Time · ";
  const detail = ` (${day}) · ${hours} h @ ${minorWithCode(t.rate_minor, t.currency.toUpperCase())}/h`;
  return {
    description: `${label}${fit(t.description?.trim() || "Work", label + detail)}${detail}`,
    qty: 1,
    unit_minor: t.value_minor,
    tax_rate_bp: 0,
  };
}

export interface AttachBillablesResult {
  invoice: InvoiceDTO;
  attached: { expenses: number; time_entries: number };
}

export async function attachBillables(
  dataId: string,
  invoiceId: string,
  input: { expenseIds: string[]; timeEntryIds: string[] }
): Promise<AttachBillablesResult> {
  // Someone else billing the same work, or editing the invoice, between the read and the write: read again.
  for (let attempt = 0; attempt < 5; attempt++) {
    const done = await attachOnce(dataId, invoiceId, input);
    if (done) {
      const invoice = await getInvoice(dataId, invoiceId);
      if (!invoice) throw new Error("Invoice not found");
      return { invoice, attached: done };
    }
    await new Promise((r) => setTimeout(r, retryDelayMs(attempt)));
  }
  throw new Error("This invoice or the work on it is being changed. Reload it and try again.");
}

/** Thrown inside the transaction to undo it when what was read is no longer true. */
class Changed extends Error {}

const UNBILLED_EXPENSES = `user_id = $1 AND id = ANY($2::text[]) AND billable = TRUE AND invoice_id IS NULL`;
const UNBILLED_TIME = `${UNBILLED_EXPENSES} AND ended_at IS NOT NULL`;

/** One try. Null when something changed under it, and then nothing was written. */
async function attachOnce(dataId: string, invoiceId: string, input: { expenseIds: string[]; timeEntryIds: string[] }): Promise<AttachBillablesResult["attached"] | null> {
  // Read first: the write below only happens while the invoice is still this version.
  const version = await queryOne<{ items: string; updated_at: string | null; place_of_supply?: string | null; reverse_charge?: boolean | null }>(`SELECT i.*, i.updated_at::text AS updated_at FROM invoices i WHERE id = $1 AND user_id = $2`, [invoiceId, dataId]);
  const inv = await getInvoice(dataId, invoiceId);
  if (!version || !inv) throw new Error("Invoice not found");
  if (inv.status !== "draft") throw new Error("Billables can only be added to a draft invoice");
  if (inv.credited_minor > 0) throw new Error("Line items and currency cannot change after a credit note was issued");
  // Lines that cannot be read would be replaced by the new ones.
  if (inv.items.length === 0 && version.items.trim() !== "[]") throw new Error("The lines of this invoice cannot be read, so nothing was added");

  const expenses = input.expenseIds.length
    ? (await query<ExpenseRow>(`SELECT * FROM expenses WHERE ${UNBILLED_EXPENSES} ORDER BY spent_at ASC, id ASC`, [dataId, input.expenseIds])).map(toExpenseDTO)
    : [];
  const time = input.timeEntryIds.length
    ? (await query<TimeEntryRow>(`SELECT * FROM time_entries WHERE ${UNBILLED_TIME} ORDER BY started_at ASC, id ASC`, [dataId, input.timeEntryIds])).map(toTimeEntryDTO)
    : [];
  if (expenses.length === 0 && time.length === 0) throw new Error("Nothing to bill: no unbilled billable rows matched");

  for (const e of expenses) if (e.currency.toUpperCase() !== inv.currency.toUpperCase()) throw new Error(`Currency mismatch: expense in ${e.currency}, invoice in ${inv.currency}`);
  for (const t of time) if (t.currency.toUpperCase() !== inv.currency.toUpperCase()) throw new Error(`Currency mismatch: time entry in ${t.currency}, invoice in ${inv.currency}`);

  const lines = new Map<string, LineItem>([...expenses.map((e) => [e.id, expenseLineItem(e)] as const), ...time.map((t) => [t.id, timeLineItem(t)] as const)]);
  const items: LineItem[] = [...inv.items, ...lines.values()];
  if (items.length > MAX_INVOICE_LINES) throw new Error(`An invoice holds ${MAX_INVOICE_LINES} lines at most, and this would make ${items.length}. Add fewer, and put the rest on another invoice.`);
  // The same check that reads an invoice back: lines it would refuse must never be saved.
  if (!LineItemsSchema.safeParse(items).success) throw new Error("One of these amounts is too large for an invoice line, so nothing was added");

  const pos = version.place_of_supply && /^[A-Z]{2}$/.test(version.place_of_supply) ? version.place_of_supply : null;
  const totals = await resolveDocumentTotals(dataId, items, { contactId: inv.contact_id, shipTo: pos ? { state: pos, country: pos } : null, reverseCharge: version.reverse_charge === true });
  assertNonNegativeTotal(totals);

  const unchanged = (id: string, line: LineItem) => JSON.stringify(lines.get(id)) === JSON.stringify(line);
  try {
    await withRetry(() =>
      transaction(async (c) => {
        // Claimed in the same step as the lines: work is on one invoice or on none.
        const e = expenses.length ? (await c.query<ExpenseRow>(`UPDATE expenses SET invoice_id = $3 WHERE ${UNBILLED_EXPENSES} RETURNING *`, [dataId, expenses.map((x) => x.id), invoiceId])).rows : [];
        const t = time.length ? (await c.query<TimeEntryRow>(`UPDATE time_entries SET invoice_id = $3 WHERE ${UNBILLED_TIME} RETURNING *`, [dataId, time.map((x) => x.id), invoiceId])).rows : [];
        const same = e.length === expenses.length && t.length === time.length && e.map(toExpenseDTO).every((x) => x.currency.toUpperCase() === inv.currency.toUpperCase() && unchanged(x.id, expenseLineItem(x))) && t.map(toTimeEntryDTO).every((x) => unchanged(x.id, timeLineItem(x)));
        if (!same) throw new Changed();
        const saved = await c.query(
          `UPDATE invoices SET items = $3, subtotal_minor = $4, tax_minor = $5, total_minor = $6, tax_breakdown = $7, updated_at = NOW()
            WHERE id = $1 AND user_id = $2 AND status = 'draft' AND COALESCE(paid_minor, 0) <= $6 AND items = $8 AND updated_at IS NOT DISTINCT FROM $9::timestamptz RETURNING id`,
          [invoiceId, dataId, JSON.stringify(items), totals.subtotal_minor, totals.tax_minor, totals.total_minor, JSON.stringify(totals.breakdown), version.items, version.updated_at]
        );
        if (saved.rows.length === 0) throw new Changed();
      })
    );
  } catch (err) {
    // 40P01: two requests claimed the same rows in a different order and the database stopped this one.
    if (err instanceof Changed || (err as { code?: unknown } | null)?.code === "40P01") return null;
    throw err;
  }
  await saveComplianceMeta("invoices", dataId, invoiceId, totals);
  return { expenses: expenses.length, time_entries: time.length };
}

import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { refundOnce, type RefundOnceInput } from "@/lib/payments/refunds";
import { CurrencySchema, LineItemsSchema, parseItems, type LineItem } from "./items";
import { parseBreakdown, type TaxBreakdownRow } from "./tax";
import { resolveDocumentTotals, type DocumentTotals } from "./tax-rates";
import { chargedWorking, shareOfCharge, shareOut, type ChargedInvoice } from "./charged";
import { getBillingSettings } from "./settings";
import { fmtMoney } from "./format";
import { resolveCurrency } from "./workspace-currency";
import { getInvoice, listPayments, recomputeInvoiceStatus, type PaymentRow } from "./invoices";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { RefundRequestKey } from "./refund-key";

/**
 * Credit notes (negative documents against an invoice or a contact) and
 * refunds of recorded payments through the active payment provider.
 *
 * A credit note is drafted, then issued. Issuing against an invoice marks it
 * `applied`: from then on it lowers what is owed on that invoice (see ./credits)
 * and on the customer's account. A later refund that references the note marks
 * it `refunded`.
 */

export type CreditNoteStatus = "draft" | "issued" | "applied" | "refunded";

export interface CreditNoteDTO {
  id: string;
  invoice_id: string | null;
  invoice_number: string | null;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  number: string;
  items: LineItem[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  tax_breakdown: TaxBreakdownRow[];
  currency: string;
  reason: string | null;
  status: CreditNoteStatus;
  issued_at: string | null;
  created_at: string;
  updated_at: string;
}

interface Row {
  id: string;
  invoice_id: string | null;
  invoice_number: string | null;
  contact_id: string | null;
  contact_name: string | null;
  contact_email: string | null;
  number: string;
  items: string | null;
  subtotal_minor: string | number;
  tax_minor: string | number;
  total_minor: string | number;
  tax_breakdown: string | null;
  currency: string;
  reason: string | null;
  status: CreditNoteStatus;
  issued_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

/** Providers that move money online, and so leave an open refund row behind while they answer (see payments/refunds). */
const isOnlineProvider = (id: string): boolean => id === "stripe" || id === "razorpay" || id === "simulated";

const iso = (v: string | Date): string => (v instanceof Date ? v.toISOString() : String(v));

function toDTO(r: Row): CreditNoteDTO {
  return {
    id: r.id,
    invoice_id: r.invoice_id,
    invoice_number: r.invoice_number,
    contact_id: r.contact_id,
    contact_name: r.contact_name,
    contact_email: r.contact_email,
    number: r.number,
    items: parseItems(r.items),
    subtotal_minor: Number(r.subtotal_minor),
    tax_minor: Number(r.tax_minor),
    total_minor: Number(r.total_minor),
    tax_breakdown: parseBreakdown(r.tax_breakdown),
    currency: r.currency,
    reason: r.reason,
    status: r.status,
    issued_at: r.issued_at ? iso(r.issued_at) : null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

const SELECT = `
  SELECT n.*, i.number AS invoice_number, c.full_name AS contact_name, c.email AS contact_email
    FROM credit_notes n
    LEFT JOIN invoices i ON i.id = n.invoice_id
    LEFT JOIN crm_contacts c ON c.id = n.contact_id`;

export const CreditNoteInputSchema = z
  .object({
    invoice_id: z.string().max(100).nullable().optional(),
    contact_id: z.string().max(100).nullable().optional(),
    /** Omit to credit the full invoice (its line items are copied). */
    items: LineItemsSchema.min(1).optional(),
    currency: CurrencySchema.optional(),
    reason: z.string().trim().max(2000).nullable().optional(),
    /** Issue immediately instead of leaving a draft. */
    issue: z.boolean().optional(),
  })
  .strict();
export type CreditNoteInput = z.infer<typeof CreditNoteInputSchema>;

export async function listCreditNotes(dataId: string, opts: { status?: string; invoice_id?: string; contact_id?: string; limit?: number; cursor?: Cursor | null } = {}): Promise<CreditNoteDTO[]> {
  if (!(await tableExists("credit_notes"))) return [];
  const params: unknown[] = [dataId];
  let sql = `${SELECT} WHERE n.user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND n.status = $${params.length}`;
  }
  if (opts.invoice_id) {
    params.push(opts.invoice_id);
    sql += ` AND n.invoice_id = $${params.length}`;
  }
  if (opts.contact_id) {
    params.push(opts.contact_id);
    sql += ` AND n.contact_id = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "n." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  sql += ` ORDER BY ${keysetOrder("n.")} LIMIT $${params.length}`;
  return (await query<Row>(sql, params)).map(toDTO);
}

export async function getCreditNote(dataId: string, id: string): Promise<CreditNoteDTO | null> {
  const row = await queryOne<Row>(`${SELECT} WHERE n.id = $1 AND n.user_id = $2`, [id, dataId]);
  return row ? toDTO(row) : null;
}

/** Sum of non-draft credit notes already recorded against an invoice (minor units). */
async function creditedAgainstInvoice(dataId: string, invoiceId: string, excludeId: string | null = null): Promise<number> {
  const prior = await queryOne<{ total: string | null }>(
    `SELECT SUM(total_minor) AS total FROM credit_notes WHERE invoice_id = $1 AND user_id = $2 AND status <> 'draft' AND ($3::text IS NULL OR id <> $3)`,
    [invoiceId, dataId, excludeId]
  );
  return Number(prior?.total ?? 0);
}

export { shareOut };

/** What typed lines come to against an invoice: at the invoice's own tax, not today's. */
async function totalsAsCharged(dataId: string, inv: ChargedInvoice, items: LineItem[]): Promise<DocumentTotals> {
  const working = await chargedWorking(dataId, inv);
  if (working) return working(items);
  // The invoice's lines cannot be worked out again: the tax is the same share of these as of everything charged.
  const entered = items.reduce((s, i) => s + Math.round(i.qty * i.unit_minor), 0);
  const { prices_include_tax } = await getBillingSettings(dataId);
  const gross = prices_include_tax || !inv.subtotal_minor ? entered : Math.round((entered * inv.total_minor) / inv.subtotal_minor);
  return prices_include_tax ? shareOfCharge(inv, gross) : shareOfCharge(inv, gross, gross - entered);
}

/** `charged` is set only by refunds that have already worked the figures out from the invoice. */
export async function createCreditNote(dataId: string, input: CreditNoteInput, charged?: DocumentTotals): Promise<CreditNoteDTO> {
  let items = input.items ?? null;
  let contactId = input.contact_id ?? null;
  let currency = input.currency?.toUpperCase() ?? null;
  // A caller-supplied contact must belong to this org, whether or not an invoice is referenced.
  if (contactId) {
    const c = await queryOne(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2`, [contactId, dataId]);
    if (!c) throw new Error("Contact not found");
  }
  let inv: Awaited<ReturnType<typeof getInvoice>> = null;
  if (input.invoice_id) {
    inv = await getInvoice(dataId, input.invoice_id);
    if (!inv) throw new Error("Invoice not found");
    if (inv.status === "draft") throw new Error("Issue the invoice before crediting it");
    if (inv.status === "void") throw new Error("Invoice is void");
    if (!items) items = inv.items;
    contactId = contactId ?? inv.contact_id;
    // The cap below compares minor units, which only means something in the invoice's currency.
    if (currency && currency !== inv.currency.toUpperCase()) throw new Error(`Credit note currency ${currency} does not match invoice currency ${inv.currency}`);
    currency = currency ?? inv.currency;
  }
  if (!items || items.length === 0) throw new Error("Add at least one line item or reference an invoice");

  // The invoice's own lines credit what it charged. Worked out again they would take today's rates.
  const asCharged = !input.items && inv && (inv.tax_breakdown?.length || inv.tax_minor === 0) ? { subtotal_minor: inv.subtotal_minor, tax_minor: inv.tax_minor, total_minor: inv.total_minor, breakdown: inv.tax_breakdown } : null;
  const typed = input.items && inv ? totalsAsCharged(dataId, inv, items) : null;
  const [settings, totals] = await Promise.all([getBillingSettings(dataId), charged ?? asCharged ?? typed ?? resolveDocumentTotals(dataId, items, { contactId })]);
  if (inv) {
    // Credits against an invoice can never exceed what was invoiced.
    const prior = await creditedAgainstInvoice(dataId, inv.id);
    if (prior + totals.total_minor > inv.total_minor) throw new Error("Credit exceeds the invoice total");
  }
  const number = await nextDocNumber(dataId, "credit_note", settings.credit_note_prefix);
  const id = randomUUID();
  await query(
    `INSERT INTO credit_notes (id, user_id, invoice_id, contact_id, number, items, subtotal_minor, tax_minor, total_minor, tax_breakdown, currency, reason, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'draft')`,
    [id, dataId, input.invoice_id ?? null, contactId, number, JSON.stringify(items), totals.subtotal_minor, totals.tax_minor, totals.total_minor, JSON.stringify(totals.breakdown), currency ?? (await resolveCurrency(dataId)), input.reason ?? null]
  );
  if (input.issue) return issueCreditNote(dataId, id);
  const out = await getCreditNote(dataId, id);
  if (!out) throw new Error("Credit note vanished after insert");
  return out;
}

export async function issueCreditNote(dataId: string, id: string): Promise<CreditNoteDTO> {
  const cn = await getCreditNote(dataId, id);
  if (!cn) throw new Error("Credit note not found");
  if (cn.status !== "draft") throw new Error(`Credit note is already ${cn.status}`);
  const next: CreditNoteStatus = cn.invoice_id ? "applied" : "issued";
  const invoiceId = cn.invoice_id;
  let flipped = false;
  await withRetry(() =>
    transaction(async (c) => {
      flipped = false;
      if (invoiceId) {
        // The invoice row first: notes issued at the same time, a void and a payment each see the ones before them.
        // The cap is checked again here, because several drafts can each pass the check made when they were written.
        const inv = (await c.query<{ status: string; total_minor: string; currency: string }>(`UPDATE invoices SET updated_at = updated_at WHERE id = $1 AND user_id = $2 RETURNING status, total_minor, currency`, [invoiceId, dataId])).rows[0];
        if (!inv) throw new Error("Invoice not found");
        if (inv.status === "void") throw new Error("Invoice is void");
        if (inv.currency.toUpperCase() !== cn.currency.toUpperCase()) throw new Error(`Credit note currency ${cn.currency} does not match invoice currency ${inv.currency}`);
        const prior = (await c.query<{ total: string | null }>(`SELECT SUM(total_minor) AS total FROM credit_notes WHERE invoice_id = $1 AND user_id = $2 AND status <> 'draft' AND id <> $3`, [invoiceId, dataId, id])).rows[0];
        if (Number(prior?.total ?? 0) + cn.total_minor > Number(inv.total_minor)) throw new Error("Credit exceeds the invoice total");
      }
      const r = await c.query(`UPDATE credit_notes SET status = $3, issued_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft' RETURNING id`, [id, dataId, next]);
      flipped = r.rows.length > 0;
    })
  );
  if (!flipped) throw new Error("Credit note was already issued");
  if (invoiceId) await afterCredit(dataId, invoiceId, cn);
  const out = await getCreditNote(dataId, id);
  await emitEvent(dataId, {
    type: "credit_note.issued",
    entity: "credit_note",
    entityId: id,
    data: { number: cn.number, invoice_id: cn.invoice_id, contact_id: cn.contact_id, total_minor: cn.total_minor, currency: cn.currency, status: next, reason: cn.reason },
  });
  return out ?? { ...cn, status: next, issued_at: new Date().toISOString() };
}

/**
 * The invoice owes less now: settle it when nothing is left, let its payment plan know, and hold money that came in
 * while the note was being written. The note itself stands whatever happens here: the overdue run settles the
 * invoice later, and every amount asked for is worked out from the note.
 */
async function afterCredit(dataId: string, invoiceId: string, cn: CreditNoteDTO): Promise<void> {
  try {
    await recomputeInvoiceStatus(invoiceId);
    const { reconcilePlan } = await import("@/lib/payment-plans/plans");
    await reconcilePlan(dataId, invoiceId);
    const { checkOverpayment, openHoldTotal } = await import("@/lib/payments/holds");
    await checkOverpayment(dataId, invoiceId);
    const inv = await getInvoice(dataId, invoiceId);
    // Credit on money already received: it is owed back. Nothing is sent back by itself.
    const due = inv ? Math.min(cn.total_minor, inv.refund_due_minor - (await openHoldTotal(dataId, invoiceId))) : 0;
    if (inv && due > 0) {
      const { notifyTeam } = await import("@/lib/payments/notify");
      await notifyTeam(dataId, `Credit note ${cn.number}: money to give back`, `Invoice ${inv.number} was already paid. ${fmtMoney(due, inv.currency)} is owed back to the customer: refund it on the invoice.`, { invoice_id: inv.id, credit_note_id: cn.id, href: `/billing?invoice=${encodeURIComponent(inv.id)}` });
    }
  } catch (err) {
    console.error(`[credit-notes] follow up of ${cn.id} on invoice ${invoiceId} failed:`, err);
  }
}

export async function deleteDraftCreditNote(dataId: string, id: string): Promise<boolean> {
  const cn = await getCreditNote(dataId, id);
  if (!cn) return false;
  if (cn.status !== "draft") throw new Error("Only draft credit notes can be deleted");
  await query(`DELETE FROM credit_notes WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return true;
}

/* ─── refunds ──────────────────────────────────────────────────────────── */

export const RefundBodySchema = z
  .object({
    paymentId: z.string().min(1).max(100),
    amount_minor: z.number().int().positive().max(1_000_000_000_000),
    credit_note_id: z.string().max(100).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
    /**
     * Also credit the refunded amount, so the customer does not owe it again and is never reminded for it. Leave it
     * out for the usual rule: a shop order is credited, anything else is left as it is. `false` keeps the invoice
     * owing (the money was refunded by mistake, or the customer still owes it).
     */
    also_credit: z.boolean().optional(),
    /** One-time key of the refund dialog; see `refundOnRequestKey`. */
    request_key: RefundRequestKey.optional(),
  })
  .strict();
export type RefundBody = z.infer<typeof RefundBodySchema>;

export interface RefundOutcome {
  payment: PaymentRow;
  refund_ref: string;
  invoice_status: string | null;
  /** The credit note issued for this refund, when one was. */
  credit_note: { id: string; number: string; total_minor: number } | null;
}

/**
 * The note's money went back through a payment of this invoice. A note that named no invoice belongs to this one from
 * now on: the refund lowered what was paid here, and without the note the customer would be asked for it again.
 */
async function markRefunded(dataId: string, cn: CreditNoteDTO, invoiceId: string, currency: string): Promise<void> {
  const place = !cn.invoice_id && cn.currency.toUpperCase() === currency.toUpperCase();
  await withRetry(() =>
    transaction(async (c) => {
      let target: string | null = null;
      if (place) {
        const inv = (await c.query<{ status: string; total_minor: string; contact_id: string | null }>(`UPDATE invoices SET updated_at = updated_at WHERE id = $1 AND user_id = $2 RETURNING status, total_minor, contact_id`, [invoiceId, dataId])).rows[0];
        const prior = (await c.query<{ total: string | null }>(`SELECT SUM(total_minor) AS total FROM credit_notes WHERE invoice_id = $1 AND user_id = $2 AND status <> 'draft'`, [invoiceId, dataId])).rows[0];
        const same = !cn.contact_id || cn.contact_id === inv?.contact_id;
        if (inv && inv.status !== "void" && same && Number(prior?.total ?? 0) + cn.total_minor <= Number(inv.total_minor)) target = invoiceId;
      }
      await c.query(`UPDATE credit_notes SET status = 'refunded', invoice_id = COALESCE(invoice_id, $3), updated_at = NOW() WHERE id = $1 AND user_id = $2`, [cn.id, dataId, target]);
    })
  );
}

/** Orders (shop and tickets) are credited when they are refunded: the sale is undone, not the payment alone. Tills have their own route. */
async function isOrderInvoice(dataId: string, invoiceId: string): Promise<boolean> {
  try {
    return Boolean(await queryOne(`SELECT id FROM orders WHERE invoice_id = $1 AND user_id = $2 AND COALESCE(channel, '') NOT IN ('pos') LIMIT 1`, [invoiceId, dataId]));
  } catch {
    return false;
  }
}

/**
 * Credit the money that just went back, so the invoice owes nothing for it, the sale comes out of revenue and tax,
 * and the customer is not asked for it again. The credit is what the refund left owing: money handed back beyond the
 * invoice total (an overpayment) is not credited. Never throws: the refund already happened.
 */
async function creditRefund(dataId: string, invoiceId: string, amount: number, reason: string | null, returned?: LineItem[]): Promise<RefundOutcome["credit_note"]> {
  try {
    const inv = await getInvoice(dataId, invoiceId);
    if (!inv || inv.status === "draft" || inv.status === "void") return null;
    const net = (await listPayments(invoiceId)).filter((x) => x.status === "succeeded").reduce((sum, x) => sum + Number(x.amount_minor) - Number(x.refunded_minor ?? 0), 0);
    const owed = Math.max(0, inv.total_minor - net - inv.credited_minor);
    const gross = Math.min(amount, owed);
    if (gross <= 0) return null;
    const label = `Refund on invoice ${inv.number}`;
    const whole = gross === inv.total_minor && inv.credited_minor === 0;
    const input = { invoice_id: invoiceId, reason: reason ?? label, issue: true };
    let note: CreditNoteDTO;
    if (whole) note = await createCreditNote(dataId, input);
    else {
      const working = await chargedWorking(dataId, inv);
      if (working) {
        // A shop return says what came back. Otherwise the money is shared between the tax rates the invoice charged.
        // The lines are written the way this invoice's prices were, even if that setting was switched since.
        const items = (await creditLinesByRate(dataId, inv, gross, label, working.inclusive, returned)) ?? refundCreditLines(inv, gross, label, working.inclusive);
        note = await createCreditNote(dataId, { ...input, items });
      } else {
        const { prices_include_tax: inclusive } = await getBillingSettings(dataId);
        const share = shareOfCharge(inv, gross);
        const [line] = refundCreditLines(inv, gross, label, true);
        note = await createCreditNote(dataId, { ...input, items: [{ ...line, unit_minor: inclusive ? gross : share.subtotal_minor }] }, share);
      }
    }
    return { id: note.id, number: note.number, total_minor: note.total_minor };
  } catch (err) {
    console.error(`[credit-notes] credit for the refund on ${invoiceId} failed:`, err instanceof Error ? err.message : err);
    try {
      const { notifyTeam } = await import("@/lib/payments/notify");
      await notifyTeam(dataId, "Credit the refund you just made", `The refund was sent, but the credit note for it could not be written. Credit it on the invoice, or the customer will show as owing it again.`, { invoice_id: invoiceId, href: `/billing?invoice=${encodeURIComponent(invoiceId)}` });
    } catch {
      /* the log above is all that is left */
    }
    return null;
  }
}

/** What a line's tax is worked out from: everything but what it is, how many and what it cost. */
function taxTreatment(it: LineItem): Pick<LineItem, "tax_rate_bp" | "tax_rate_id" | "tax_rate_ids" | "hsn_sac" | "ledger"> {
  return {
    tax_rate_bp: it.tax_rate_bp ?? 0,
    ...(it.tax_rate_id ? { tax_rate_id: it.tax_rate_id } : {}),
    ...(it.tax_rate_ids?.length ? { tax_rate_ids: it.tax_rate_ids } : {}),
    ...(it.hsn_sac ? { hsn_sac: it.hsn_sac } : {}),
    ...(it.ledger ? { ledger: it.ledger } : {}),
  };
}

/**
 * Lines that credit exactly `gross` of an invoice, each tax rate at its own: the amount is shared between the goods
 * that came back (`returned`), or else between the rates the invoice charged, in proportion to what is still
 * uncredited at each. Null when the invoice charged a single rate and nothing says what came back (its own figures
 * already say it), and when its lines cannot be worked out as it was charged.
 */
export async function creditLinesByRate(dataId: string, inv: ChargedInvoice, gross: number, label: string, inclusive: boolean, returned?: LineItem[]): Promise<LineItem[] | null> {
  const byRate = (items: LineItem[]) => {
    const out = new Map<string, LineItem[]>();
    for (const it of items) {
      const key = JSON.stringify(taxTreatment(it));
      out.set(key, [...(out.get(key) ?? []), it]);
    }
    return out;
  };
  const charged = byRate(returned?.length ? returned : inv.items);
  if (!returned?.length && charged.size < 2) return null;
  const totalsOf = await chargedWorking(dataId, inv);
  if (!totalsOf) return null;
  const notes = returned?.length ? [] : await query<{ items: string | null }>(`SELECT items FROM credit_notes WHERE invoice_id = $1 AND user_id = $2 AND status <> 'draft'`, [inv.id, dataId]);
  const credited = byRate(notes.flatMap((n) => parseItems(n.items)));
  const groups = await Promise.all(
    [...charged].map(async ([key, items]) => {
      const totals = await totalsOf(items);
      const back = credited.has(key) ? (await totalsOf(credited.get(key)!)).total_minor : 0;
      return {
        treatment: taxTreatment(items[0]),
        total: Math.max(0, totals.total_minor),
        open: Math.max(0, totals.total_minor - back),
        rate: totals.subtotal_minor > 0 ? totals.tax_minor / totals.subtotal_minor : 0,
      };
    })
  );
  const parts = shareOut(gross, groups.map((g) => (groups.some((x) => x.open > 0) ? g.open : g.total)));
  const lines: LineItem[] = groups.flatMap((g, i) =>
    parts[i] > 0 ? [{ description: label, qty: 1, unit_minor: inclusive ? parts[i] : Math.round(parts[i] / (1 + g.rate)), ...g.treatment }] : []
  );
  if (lines.length === 0) return null;
  const rest = gross - (await totalsOf(lines)).total_minor;
  if (rest !== 0) lines.push({ description: "Rounding", qty: 1, unit_minor: rest, tax_rate_bp: 0 });
  return lines;
}

/** Lines that credit exactly `gross` of an invoice, split into net and tax at the invoice's own average rate. */
export function refundCreditLines(inv: { subtotal_minor: number; tax_minor: number }, gross: number, label: string, inclusive: boolean): LineItem[] {
  const taxBp = inv.subtotal_minor > 0 && inv.tax_minor > 0 ? Math.max(0, Math.min(10_000, Math.round((inv.tax_minor * 10_000) / inv.subtotal_minor))) : 0;
  // Prices that include tax: the tax comes out of the amount, nothing is added on top.
  if (taxBp <= 0 || inclusive) return [{ description: label, qty: 1, unit_minor: gross, tax_rate_bp: taxBp }];
  const net = Math.round((gross * 10_000) / (10_000 + taxBp));
  const rest = gross - net - Math.floor((net * taxBp) / 10_000 + 0.5);
  const lines: LineItem[] = [{ description: label, qty: 1, unit_minor: net, tax_rate_bp: taxBp }];
  if (rest !== 0) lines.push({ description: "Rounding", qty: 1, unit_minor: rest, tax_rate_bp: 0 });
  return lines;
}

/**
 * Refund part or all of a succeeded payment. The provider that took the
 * payment performs the refund (the simulated provider always succeeds);
 * the payment row keeps a cumulative `refunded_minor` and the invoice status
 * is recomputed from net receipts.
 *
 * What was refunded is recorded on the payment before the money can be answered for, but never before the open
 * refund row exists (the books read that row to know a refund is still in flight): for a provider payment the claim
 * is made by `afterOpen`, which `refundOnce` calls right after it writes that row and before it asks the provider.
 *
 * A refund that leaves the invoice owing is credited (a shop order always, anything else when `also_credit` is
 * true), so the customer is not asked for it again; see `creditRefund`.
 */
export async function refundPayment(dataId: string, invoiceId: string, body: RefundBody, opts: { onSent?: () => void; /** The goods coming back, when known (a shop return): sets the tax on the credit note. */ returned?: LineItem[] } = {}): Promise<RefundOutcome> {
  // Store credit handed out before it was recorded on the payments is recorded first, so it cannot be given twice.
  await settleOldStoreCredit(dataId, invoiceId);
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new Error("Invoice not found");
  const payments = await listPayments(invoiceId);
  const p = payments.find((x) => x.id === body.paymentId);
  if (!p) throw new Error("Payment not found");
  if (p.status !== "succeeded") throw new Error("Only succeeded payments can be refunded");
  const already = Number(p.refunded_minor ?? 0);
  const refundable = Number(p.amount_minor) - already;
  if (body.amount_minor > refundable) throw new Error(`Refund exceeds the refundable amount (${refundable} minor units)`);

  let cn: CreditNoteDTO | null = null;
  if (body.credit_note_id) {
    cn = await getCreditNote(dataId, body.credit_note_id);
    if (!cn) throw new Error("Credit note not found");
    if (cn.status === "draft") throw new Error("Issue the credit note before refunding it");
    if (cn.status === "refunded") throw new Error("Credit note was already refunded");
    if (cn.invoice_id && cn.invoice_id !== invoiceId) throw new Error("Credit note belongs to a different invoice");
    if (body.amount_minor > cn.total_minor) throw new Error(`Refund exceeds the credit note total (${cn.total_minor} minor units)`);
  }

  if (p.provider === "security_deposit") throw new Error("This was settled from a deposit. Release the deposit instead of refunding the payment.");

  // Gift cards sold on this invoice give up what is left on them before their price goes back.
  const { soldCardsOf, cardValueToTake, takeFromCards } = await import("@/lib/engagement/sold-cards");
  const sold = await soldCardsOf(dataId, invoiceId);
  const cardValue = cardValueToTake(sold, netReceived(payments), body.amount_minor, p.currency);

  // Claim the amount on the payment row before money can move: the conditional UPDATE on the
  // previous refunded total means two concurrent refunds can never both reach the provider.
  let claimedNow = false;
  const claim = async (): Promise<void> => {
    if (claimedNow) return;
    const claimed = await query<{ id: string }>(
      `UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) + $2, refunded_at = NOW()
        WHERE id = $1 AND COALESCE(refunded_minor, 0) = $3 RETURNING id`,
      [p.id, body.amount_minor, already]
    );
    if (claimed.length === 0) throw new Error("Payment changed while refunding; reload and try again");
    claimedNow = true;
  };
  const online = p.provider !== "gift_card" && p.provider !== "deposit" && isOnlineProvider(p.provider);
  // Only an online refund has an open row to wait for. Everything else is settled on the spot: claim first.
  if (!online) await claim();

  let result: { refundRef: string };
  let putBack: (() => Promise<void>) | null = null;
  try {
    if (cardValue > 0) putBack = await takeFromCards(dataId, sold, cardValue);
    if (p.provider === "gift_card") {
      // Gift-card payments are refunded back onto the card, never through a payment provider.
      const { refundGiftCardPayment } = await import("@/lib/engagement/giftcards");
      result = { refundRef: await refundGiftCardPayment(dataId, p.provider_ref ?? "", body.amount_minor, invoiceId) };
    } else if (p.provider === "deposit") {
      // Paid from a deposit: the money goes back to being held for the customer, then it can be refunded or used again.
      const { returnDepositPayment } = await import("@/lib/payment-plans/deposits");
      result = { refundRef: await returnDepositPayment(dataId, p.provider_ref ?? "", body.amount_minor, already + body.amount_minor) };
    } else {
      // Back through the account that took it. A lost answer keeps the claim: the sweep finds out what happened.
      const input: RefundOnceInput = {
        dataId, key: `payment:${p.id}:${already}`, source: { kind: "invoice", id: p.id }, invoiceId, accountId: p.payment_account_id ?? null, providerId: p.provider,
        providerRef: p.provider_ref ?? p.id, amountMinor: body.amount_minor, currency: p.currency, reason: body.reason ?? null,
        afterOpen: claim,
      };
      result = await refundOnce(input);
      // A sender that did not call `afterOpen` (nothing was opened): the claim is made now, after the answer.
      await claim().catch(async (err: unknown) => {
        // The money went out but the payment moved under us: say so loudly, there is nothing to undo here.
        try {
          const { notifyTeam } = await import("@/lib/payments/notify");
          await notifyTeam(dataId, "A refund needs checking", `A refund of ${fmtMoney(body.amount_minor, p.currency)} on invoice ${inv.number} was sent, but the payment changed at the same moment and it was not recorded. Check the payment and record the refund by hand.`, { invoice_id: invoiceId, payment_id: p.id });
        } catch {
          /* the error below is what the caller sees */
        }
        throw err;
      });
    }
    opts.onSent?.();
  } catch (err) {
    // Provider refused: release the claim (only our own increment) so the amount stays refundable.
    if (claimedNow) {
      await query(
        `UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) - $2, refunded_at = CASE WHEN COALESCE(refunded_minor, 0) - $2 > 0 THEN refunded_at ELSE NULL END
          WHERE id = $1 AND COALESCE(refunded_minor, 0) = $3`,
        [p.id, body.amount_minor, already + body.amount_minor]
      ).catch((e) => console.error(`[credit-notes] could not release refund claim on payment ${p.id}:`, e));
    }
    await putBack?.().catch((e) => console.error(`[credit-notes] could not restore the gift card after a failed refund on ${invoiceId}:`, e));
    throw err;
  }
  await query(`UPDATE invoice_payments SET refund_ref = $2 WHERE id = $1`, [p.id, result.refundRef]);
  if (cn) await markRefunded(dataId, cn, inv.id, p.currency);
  // The credit goes in before the status is worked out: the invoice is settled by it, not left owing for a moment.
  // A card that was taken back is a sale undone, whatever was asked.
  const credit = !cn && (cardValue > 0 || (body.also_credit ?? (await isOrderInvoice(dataId, invoiceId)))) ? await creditRefund(dataId, invoiceId, body.amount_minor, body.reason ?? null, opts.returned) : null;
  const status = await recomputeInvoiceStatus(invoiceId);
  await emitEvent(dataId, {
    type: "payment.refunded",
    entity: "invoice",
    entityId: invoiceId,
    data: { payment_id: p.id, provider: p.provider, refund_ref: result.refundRef, amount_minor: body.amount_minor, currency: p.currency, credit_note_id: cn?.id ?? credit?.id ?? null, number: inv.number, reason: body.reason ?? null },
  });
  const fresh = (await listPayments(invoiceId)).find((x) => x.id === p.id) ?? p;
  return { payment: fresh, refund_ref: result.refundRef, invoice_status: status, credit_note: credit };
}

const netReceived = (payments: PaymentRow[]) => payments.filter((x) => x.status === "succeeded").reduce((s, x) => s + Number(x.amount_minor) - Number(x.refunded_minor ?? 0), 0);

/* ─── store credit ─────────────────────────────────────────────────────── */

/**
 * Give money back as store credit. Nothing goes to a payment provider: the amount is recorded on the payments as
 * given back, so no later refund can give it again, and the goods are credited like any refund. `issue` hands over
 * the credit itself; when it fails nothing is recorded.
 */
export async function refundToStoreCredit(dataId: string, invoiceId: string, input: { amount_minor: number; reason: string | null; returned?: LineItem[]; issue: () => Promise<void> }): Promise<RefundOutcome["credit_note"]> {
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new Error("Invoice not found");
  const payments = await listPayments(invoiceId);
  const { soldCardsOf, cardValueToTake, takeFromCards } = await import("@/lib/engagement/sold-cards");
  const sold = await soldCardsOf(dataId, invoiceId);
  const cardValue = cardValueToTake(sold, netReceived(payments), input.amount_minor, inv.currency);
  const claims: Array<{ id: string; amount: number; after: number }> = [];
  let putBack: (() => Promise<void>) | null = null;
  try {
    let left = input.amount_minor;
    for (const p of payments) {
      const already = Number(p.refunded_minor ?? 0);
      const amount = p.status === "succeeded" && p.provider !== "security_deposit" ? Math.min(left, Number(p.amount_minor) - already) : 0;
      if (amount <= 0) continue;
      const won = await query<{ id: string }>(
        `UPDATE invoice_payments SET refunded_minor = COALESCE(refunded_minor, 0) + $2, store_credit_minor = COALESCE(store_credit_minor, 0) + $2, refunded_at = NOW()
          WHERE id = $1 AND COALESCE(refunded_minor, 0) = $3 RETURNING id`,
        [p.id, amount, already]
      );
      if (won.length === 0) throw new Error("Payment changed while refunding; reload and try again");
      claims.push({ id: p.id, amount, after: already + amount });
      left -= amount;
    }
    if (left > 0) throw new Error("There is not that much left to give back on this invoice");
    if (cardValue > 0) putBack = await takeFromCards(dataId, sold, cardValue);
    await input.issue();
  } catch (err) {
    for (const c of claims) {
      await query(
        `UPDATE invoice_payments SET refunded_minor = refunded_minor - $2, store_credit_minor = store_credit_minor - $2, refunded_at = CASE WHEN refunded_minor - $2 > 0 THEN refunded_at ELSE NULL END
          WHERE id = $1 AND refunded_minor = $3`,
        [c.id, c.amount, c.after]
      ).catch((e) => console.error(`[credit-notes] could not release store credit claim on payment ${c.id}:`, e));
    }
    await putBack?.().catch((e) => console.error(`[credit-notes] could not restore the gift card after failed store credit on ${invoiceId}:`, e));
    throw err;
  }
  const credit = await creditRefund(dataId, invoiceId, input.amount_minor, input.reason, input.returned);
  await recomputeInvoiceStatus(invoiceId);
  await emitEvent(dataId, {
    type: "payment.refunded",
    entity: "invoice",
    entityId: invoiceId,
    data: { payment_id: claims[0]?.id ?? null, provider: "store_credit", refund_ref: null, amount_minor: input.amount_minor, currency: inv.currency, credit_note_id: credit?.id ?? null, number: inv.number, reason: input.reason },
  });
  return credit;
}

interface OldStoreCredit {
  id: string;
  refund_minor: string | number;
  items: string | null;
  order_items: string | null;
}

const OLD_STORE_CREDIT = `FROM return_requests r
  JOIN orders o ON o.id = r.order_id AND o.user_id = r.user_id
  JOIN gift_card_ledger g ON g.user_id = r.user_id AND g.kind = 'issue' AND g.ref_kind = 'issue' AND g.ref_id = 'credit:return:' || r.id
 WHERE r.resolution = 'store_credit' AND r.status IN ('refunded', 'closed') AND o.invoice_id IS NOT NULL`;

/**
 * Store credit given for a return used to be a gift card and nothing else. Record it the way it is recorded now:
 * against the payments, with a credit note, and owed to the card instead of counted as a promotion.
 */
export async function settleOldStoreCredit(dataId: string, invoiceId: string): Promise<void> {
  const old = await query<OldStoreCredit>(`SELECT r.id, r.refund_minor, r.items, o.items AS order_items ${OLD_STORE_CREDIT} AND r.user_id = $1 AND o.invoice_id = $2`, [dataId, invoiceId]).catch((err) => {
    if ((err as { code?: string })?.code === "42P01") return [];
    throw err;
  });
  for (const r of old) {
    const from = `credit:return:${r.id}`;
    const to = `storecredit:return:${r.id}`;
    const rename = (a: string, b: string) => query<{ id: string; gift_card_id: string }>(`UPDATE gift_card_ledger SET ref_id = $3 WHERE user_id = $1 AND kind = 'issue' AND ref_kind = 'issue' AND ref_id = $2 RETURNING id, gift_card_id`, [dataId, a, b]);
    // Taking the reference over is the claim: only one runner settles this return.
    const [row] = await rename(from, to);
    if (!row) continue;
    try {
      const payments = await listPayments(invoiceId);
      const given = Number(r.refund_minor);
      const amount = Math.min(given, netReceived(payments.filter((x) => x.provider !== "security_deposit")));
      if (amount > 0) {
        const back = parseJsonList<{ product_id?: string | null; description: string; qty: number }>(r.items);
        const sold = parseItems(r.order_items);
        const returned = back.flatMap((l) => {
          const match = sold.find((i) => i.unit_minor > 0 && (l.product_id ? i.product_id === l.product_id : i.description === l.description));
          return match ? [{ ...match, qty: Math.min(l.qty, match.qty) }] : [];
        });
        await refundToStoreCredit(dataId, invoiceId, { amount_minor: amount, reason: "Store credit for a return", returned, issue: async () => undefined });
      }
      await query(`UPDATE gift_cards SET issued_via = 'store_credit', updated_at = NOW() WHERE id = $1 AND user_id = $2`, [row.gift_card_id, dataId]);
      await takeBackPromotionEntry(dataId, row.id);
      if (amount < given) {
        const { notifyTeam } = await import("@/lib/payments/notify");
        await notifyTeam(dataId, "Store credit and a refund were both given", "A returned order was given store credit and was also refunded. Check the order and, if it was paid back twice, cancel the unused gift card.", { invoice_id: invoiceId, href: `/billing?invoice=${encodeURIComponent(invoiceId)}` });
      }
    } catch (err) {
      await rename(to, from);
      throw err;
    }
  }
}

function parseJsonList<T>(raw: string | null): T[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/** The books counted the old store credit card as a promotion when it was issued: undo that entry if there is one. */
async function takeBackPromotionEntry(dataId: string, ledgerRowId: string): Promise<void> {
  try {
    if (!(await tableExists("journal_entries"))) return;
    const { findBySource, reverseEntry } = await import("@/lib/ledger/journal");
    const entry = await findBySource(dataId, "gift_card", ledgerRowId, "");
    if (entry?.status === "posted") await reverseEntry(dataId, entry.id, { memo: "Store credit now recorded with the return", onClosed: "next_open", silent: true, ignoreBankMatch: true });
  } catch (err) {
    console.error(`[credit-notes] could not correct the books for store credit ${ledgerRowId}:`, err instanceof Error ? err.message : err);
  }
}

/* ─── catching up on older refunds ─────────────────────────────────────── */

/** Older store credit, and ticket refunds that were never credited. Safe to run again: what is done no longer matches. */
export async function catchUpRefunds(limit = 50): Promise<{ store_credit: number; tickets: number }> {
  const out = { store_credit: 0, tickets: 0 };
  const missing = (err: unknown) => {
    if ((err as { code?: string })?.code !== "42P01") console.error("[credit-notes] refund catch-up could not look:", err);
    return [];
  };
  const stores = await query<{ user_id: string; invoice_id: string }>(`SELECT r.user_id, o.invoice_id ${OLD_STORE_CREDIT} LIMIT $1`, [limit]).catch(missing);
  for (const s of stores) {
    try {
      await settleOldStoreCredit(s.user_id, s.invoice_id);
      out.store_credit++;
    } catch (err) {
      console.error(`[credit-notes] old store credit on invoice ${s.invoice_id} not settled:`, err);
    }
  }
  const tickets = await query<{ user_id: string; invoice_id: string; refunded: string | number }>(
    `SELECT i.user_id, i.id AS invoice_id, SUM(p.refunded_minor) AS refunded
       FROM invoices i
       JOIN orders o ON o.invoice_id = i.id AND o.user_id = i.user_id AND o.channel = 'events'
       JOIN invoice_payments p ON p.invoice_id = i.id AND p.status = 'succeeded' AND p.refunded_minor > 0
      WHERE i.status NOT IN ('draft', 'void')
        AND EXISTS (SELECT 1 FROM event_tickets t WHERE t.user_id = i.user_id AND t.order_id = o.id AND t.status = 'refunded')
        AND NOT EXISTS (SELECT 1 FROM credit_notes n WHERE n.invoice_id = i.id AND n.user_id = i.user_id)
      GROUP BY i.user_id, i.id LIMIT $1`,
    [limit]
  ).catch(missing);
  for (const t of tickets) {
    if (await creditRefund(t.user_id, t.invoice_id, Number(t.refunded), "Ticket refund")) out.tickets++;
  }
  return out;
}

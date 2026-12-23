import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { nextDocNumber } from "@/lib/docs/numbering";
import { emitEvent } from "@/lib/events/bus";
import { refundOnce, type RefundOnceInput } from "@/lib/payments/refunds";
import { CurrencySchema, LineItemsSchema, parseItems, type LineItem } from "./items";
import { parseBreakdown, type TaxBreakdownRow } from "./tax";
import { resolveDocumentTotals } from "./tax-rates";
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

export async function createCreditNote(dataId: string, input: CreditNoteInput): Promise<CreditNoteDTO> {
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
  const [settings, totals] = await Promise.all([getBillingSettings(dataId), asCharged ?? resolveDocumentTotals(dataId, items, { contactId })]);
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

/** Shop orders are credited when they are refunded: the sale is undone, not the payment alone. Tickets and tills have their own routes. */
async function isShopOrderInvoice(dataId: string, invoiceId: string): Promise<boolean> {
  try {
    return Boolean(await queryOne(`SELECT id FROM orders WHERE invoice_id = $1 AND user_id = $2 AND COALESCE(channel, '') NOT IN ('pos', 'events') LIMIT 1`, [invoiceId, dataId]));
  } catch {
    return false;
  }
}

/**
 * Credit the money that just went back, so the invoice owes nothing for it, the sale comes out of revenue and tax,
 * and the customer is not asked for it again. The credit is what the refund left owing: money handed back beyond the
 * invoice total (an overpayment) is not credited. Never throws: the refund already happened.
 */
async function creditRefund(dataId: string, invoiceId: string, amount: number, reason: string | null, taxBasis?: { subtotal_minor: number; tax_minor: number }): Promise<RefundOutcome["credit_note"]> {
  try {
    const inv = await getInvoice(dataId, invoiceId);
    if (!inv || inv.status === "draft" || inv.status === "void") return null;
    const net = (await listPayments(invoiceId)).filter((x) => x.status === "succeeded").reduce((sum, x) => sum + Number(x.amount_minor) - Number(x.refunded_minor ?? 0), 0);
    const owed = Math.max(0, inv.total_minor - net - inv.credited_minor);
    const gross = Math.min(amount, owed);
    if (gross <= 0) return null;
    const label = `Refund on invoice ${inv.number}`;
    const whole = gross === inv.total_minor && inv.credited_minor === 0;
    const settings = await getBillingSettings(dataId);
    // A shop return says what came back. Otherwise the money is shared between the tax rates the invoice charged.
    const items = whole
      ? null
      : ((taxBasis ? null : await creditLinesByRate(dataId, inv, gross, label, settings.prices_include_tax)) ?? refundCreditLines(taxBasis ?? inv, gross, label, settings.prices_include_tax));
    const note = await createCreditNote(dataId, { invoice_id: invoiceId, ...(items ? { items } : {}), reason: reason ?? label, issue: true });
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

const sameTotals = (now: { total_minor: number; tax_minor: number }, was: { total_minor: number; tax_minor: number }) => now.total_minor === was.total_minor && now.tax_minor === was.tax_minor;

/** The tax under each rate, so that two workings of the same lines can be compared. */
function taxByRate(rows: readonly TaxBreakdownRow[]): string {
  const out = new Map<string, number>();
  for (const r of rows) out.set(`${r.rate_id ?? ""}:${r.rate_bp}`, (out.get(`${r.rate_id ?? ""}:${r.rate_bp}`) ?? 0) + r.tax_minor);
  return JSON.stringify([...out].filter(([, tax]) => tax !== 0).sort(([a], [b]) => a.localeCompare(b)));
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

/**
 * Lines that credit exactly `gross` of an invoice that charged more than one tax rate: the amount is shared between
 * them in proportion to what is still uncredited at each, and every share is credited at its own rate. Null when the
 * invoice charged a single rate, where its own figures already say it, and when working its lines out today no longer
 * gives the tax it charged (a rate was changed since, or the sale was taxed by where it was sent).
 */
export async function creditLinesByRate(dataId: string, inv: { id: string; items: LineItem[]; contact_id: string | null; total_minor: number; tax_minor: number; tax_breakdown?: TaxBreakdownRow[] }, gross: number, label: string, inclusive: boolean): Promise<LineItem[] | null> {
  const byRate = (items: LineItem[]) => {
    const out = new Map<string, LineItem[]>();
    for (const it of items) {
      const key = JSON.stringify(taxTreatment(it));
      out.set(key, [...(out.get(key) ?? []), it]);
    }
    return out;
  };
  const charged = byRate(inv.items);
  if (charged.size < 2) return null;
  const notes = await query<{ items: string | null }>(`SELECT items FROM credit_notes WHERE invoice_id = $1 AND user_id = $2 AND status <> 'draft'`, [inv.id, dataId]);
  const credited = byRate(notes.flatMap((n) => parseItems(n.items)));
  const totalsOf = (items: LineItem[]) => resolveDocumentTotals(dataId, items, { contactId: inv.contact_id });
  const today = await totalsOf(inv.items);
  if (!sameTotals(today, inv) || (inv.tax_breakdown?.length && taxByRate(today.breakdown) !== taxByRate(inv.tax_breakdown))) return null;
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
export async function refundPayment(dataId: string, invoiceId: string, body: RefundBody, opts: { onSent?: () => void; /** What is being given back for, when known (a shop return): sets the tax on the credit note. */ taxBasis?: { subtotal_minor: number; tax_minor: number } } = {}): Promise<RefundOutcome> {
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
  try {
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
    throw err;
  }
  await query(`UPDATE invoice_payments SET refund_ref = $2 WHERE id = $1`, [p.id, result.refundRef]);
  if (cn) await markRefunded(dataId, cn, inv.id, p.currency);
  // The credit goes in before the status is worked out: the invoice is settled by it, not left owing for a moment.
  const credit = !cn && (body.also_credit ?? (await isShopOrderInvoice(dataId, invoiceId))) ? await creditRefund(dataId, invoiceId, body.amount_minor, body.reason ?? null, opts.taxBasis) : null;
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

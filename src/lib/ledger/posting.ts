import { query, queryOne } from "@/lib/dsql";
import { parseItems } from "@/lib/money/items";
import { parseBreakdown } from "@/lib/money/tax";
import { debitNoteRuleForId } from "@/lib/procurement/debit-note-ledger";
import { receiptUnitForLedger } from "@/lib/procurement/ledger-cost";
import { parsePoLines } from "@/lib/procurement/purchase-orders";
import { tableExists } from "@/lib/table-exists";
import { accountKeyMap, getLedgerSettings } from "./accounts";
import { baseRate, findBySource, postRuleEntry, reverseEntry } from "./journal";
import {
  billEntry, billPaymentEntry, claimPaymentEntry, commissionEntry, commissionPaymentEntry, creditNoteEntry, depositEntry, depreciationEntry, donationEntry, donationRefundEntry, expenseEntry, expenseReclassEntry, giftCardEntry, invoiceIssueEntry, payrollEntry, paymentEntry,
  OPENING_STOCK_NOTE, posCashEntry, posFloatEntry, posRefundEntry, posSaleEntry, posVarianceEntry, refundEntry, stockEntry,
  ownerPayoutEntry, ownerStatementEntry, propertyDepositEntry,
  type FxRates, type SalesLineKind,
} from "./rules";
import { LedgerError, periodEnd, toYmd, type JournalEntry, type LedgerSettings, type RuleEntry } from "./types";

/**
 * Source documents → journal. Every `sync*` function re-reads the source row
 * and posts whatever is missing (idempotent on the source key), so the same
 * code serves the event consumer, the incremental sweep and the backfill.
 *
 *   processLedgerEvents(limit)   cron: own cursor over `events` (microsecond-safe watermark,
 *                                same pattern as webhooks/dispatch.ts) + a bounded per-org sweep
 *                                of rows changed since the last tick (payments have no event)
 *   backfillLedger(dataId, opts) rebuild from source tables for orgs that enable bookkeeping later;
 *                                bounded per call, resumable with the returned cursor
 */

const CURSOR = "ledger";

export interface SyncContext {
  settings: LedgerSettings;
  /** Only documents dated on/after this day are posted. */
  from: string;
  silent?: boolean;
}

export interface SyncResult {
  posted: number;
  skipped: number;
  errors: number;
}
const zero = (): SyncResult => ({ posted: 0, skipped: 0, errors: 0 });
function add(a: SyncResult, b: SyncResult): SyncResult {
  return { posted: a.posted + b.posted, skipped: a.skipped + b.skipped, errors: a.errors + b.errors };
}

async function post(dataId: string, rule: RuleEntry | null, ctx: SyncContext, fx_rate?: number): Promise<SyncResult> {
  if (!rule || rule.lines.length === 0) return { posted: 0, skipped: 1, errors: 0 };
  if (rule.entry_date < ctx.from) return { posted: 0, skipped: 1, errors: 0 };
  try {
    const r = await postRuleEntry(dataId, rule, { silent: ctx.silent, fx_rate });
    return r.duplicate ? { posted: 0, skipped: 1, errors: 0 } : { posted: 1, skipped: 0, errors: 0 };
  } catch (err) {
    console.error(`[ledger] posting ${rule.source_kind}:${rule.source_id} failed:`, err);
    return { posted: 0, skipped: 0, errors: 1 };
  }
}

/** FX rates for a settlement in `currency`: booked = rate of the original entry, settle = today's rate. */
async function settlementFx(dataId: string, ctx: SyncContext, currency: string, bookedEntry: { fx_rate: string } | null): Promise<{ fx: FxRates | null; rate?: number }> {
  if (currency.toUpperCase() === ctx.settings.base_currency) return { fx: null };
  const settle = await baseRate(dataId, currency, ctx.settings.base_currency);
  const booked = bookedEntry ? Number(bookedEntry.fx_rate) || settle.rate : settle.rate;
  return { fx: { bookedRate: booked, settleRate: settle.rate }, rate: settle.rate };
}

/**
 * The issue entry of an invoice / bill. A document that was voided (issue
 * reversed automatically) and is live again needs a fresh issue entry;
 * `nextKey` is its event id. An entry someone reversed by hand stays reversed.
 */
async function issueState(dataId: string, kind: "invoice" | "bill", id: string): Promise<{ live: JournalEntry | null; booked: JournalEntry | null; nextKey: string | null }> {
  const rows = await query<{ id: string; source_event_id: string; status: string }>(
    `SELECT id, source_event_id, status FROM journal_entries WHERE user_id = $1 AND source_kind = $2 AND source_id = $3 ORDER BY number DESC`,
    [dataId, kind, id]
  );
  if (rows.length === 0) return { live: null, booked: null, nextKey: "issue" };
  const last = await findBySource(dataId, kind, id, rows[0].source_event_id);
  if (rows[0].status === "posted") return { live: last, booked: last, nextKey: null };
  const reversal = await findBySource(dataId, "reversal", rows[0].id, "");
  return { live: null, booked: last, nextKey: reversal && !reversal.created_by ? `issue:${rows.length + 1}` : null };
}

/* ─── invoices: issue, payments, refunds, void ─────────────────────────── */

export async function syncInvoice(dataId: string, invoiceId: string, ctx: SyncContext): Promise<SyncResult> {
  const inv = await queryOne<InvoiceRow>(
    `SELECT id, number, status, currency, contact_id, items, tax_breakdown, subtotal_minor, tax_minor, total_minor, sent_at, created_at FROM invoices WHERE user_id = $1 AND id = $2`,
    [dataId, invoiceId]
  );
  if (!inv || inv.status === "draft") return zero();
  let res = zero();
  const issue = await issueState(dataId, "invoice", inv.id);
  if (inv.status === "void" && issue.live) {
    await reverseEntry(dataId, issue.live.id, { entry_date: toYmd(new Date()), memo: `Invoice ${inv.number} voided`, onClosed: "next_open", silent: ctx.silent, ignoreBankMatch: true });
    res.posted += 1;
  }
  if (inv.status !== "void" && issue.nextKey) res = add(res, await postInvoiceIssue(dataId, inv, issue.nextKey, ctx));

  // Money that moved on a voided invoice still moved: payments and refunds post either way.
  const booked = (await issueState(dataId, "invoice", inv.id)).booked;
  return add(res, await syncInvoicePayments(dataId, inv, booked, ctx));
}

interface InvoiceRow {
  id: string; number: string; status: string; currency: string; contact_id: string | null; items: string | null; tax_breakdown: string | null;
  subtotal_minor: string; tax_minor: string; total_minor: string; sent_at: string | Date | null; created_at: string | Date;
}

async function postInvoiceIssue(dataId: string, inv: InvoiceRow, eventId: string, ctx: SyncContext): Promise<SyncResult> {
  const items = parseItems(inv.items);
  const giftIds = new Set<string>();
  const productIds = items.map((i) => i.product_id).filter((x): x is string => Boolean(x));
  if (productIds.length > 0) {
    const rows = await query<{ id: string }>(`SELECT id FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND is_gift_card = TRUE`, [dataId, productIds]).catch(() => []);
    for (const r of rows) giftIds.add(r.id);
  }
  const kindOf = (it: (typeof items)[number], amount: number): SalesLineKind => {
    if (it.ledger === "deposit" || it.ledger === "levy") return it.ledger;
    if (it.product_id && giftIds.has(it.product_id)) return "gift_card";
    if (amount < 0) return /loyalty|points/i.test(it.description) ? "loyalty" : "discount";
    return "revenue";
  };
  const rule = invoiceIssueEntry({
    id: inv.id, number: inv.number, date: toYmd(inv.sent_at ?? inv.created_at), currency: inv.currency, contact_id: inv.contact_id,
    subtotal_minor: Number(inv.subtotal_minor), tax_minor: Number(inv.tax_minor), total_minor: Number(inv.total_minor),
    lines: items.map((it) => {
      const amount = Math.round(it.qty * it.unit_minor);
      return { description: it.description, amount_minor: amount, kind: kindOf(it, amount) };
    }),
    breakdown: parseBreakdown(inv.tax_breakdown).map((b) => ({ rate_id: b.rate_id, name: b.name, tax_minor: b.tax_minor })),
  });
  // A re-issue after a void is dated when it happens, not back into the original period.
  if (rule && eventId !== "issue") rule.entry_date = toYmd(new Date());
  if (rule) rule.source_event_id = eventId;
  return post(dataId, rule, ctx);
}

async function syncInvoicePayments(dataId: string, inv: InvoiceRow, booked: JournalEntry | null, ctx: SyncContext): Promise<SyncResult> {
  let res = zero();
  const pays = await query<{ id: string; provider: string; amount_minor: string; currency: string; created_at: string | Date; refunded_minor: string | null; refunded_at: string | Date | null; store_credit_minor: string | null }>(
    `SELECT id, provider, amount_minor, currency, created_at, refunded_minor, refunded_at, store_credit_minor FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' ORDER BY created_at ASC LIMIT 500`,
    [inv.id]
  );
  if (pays.length === 0) return res;
  const map = await accountKeyMap(dataId);
  const arId = map.get("ar");
  const refundIds = pays.filter((p) => Number(p.refunded_minor ?? 0) > 0).map((p) => p.id);
  const inFlight = new Set(
    refundIds.length > 0 && (await tableExists("payment_refunds"))
      ? (await query<{ source_id: string }>(`SELECT source_id FROM payment_refunds WHERE user_id = $1 AND source_kind = 'invoice' AND source_id = ANY($2::text[]) AND status IN ('open', 'unknown') AND claimed_at > NOW() - INTERVAL '3 minutes'`, [dataId, refundIds])).map((r) => r.source_id)
      : []
  );
  for (const p of pays) {
    const { fx, rate } = await settlementFx(dataId, ctx, p.currency, booked);
    res = add(res, await post(dataId, paymentEntry({ id: p.id, invoice_number: inv.number, date: toYmd(p.created_at), currency: p.currency, amount_minor: Number(p.amount_minor), provider: p.provider, contact_id: inv.contact_id, fx }), ctx, rate));
    const cumulative = Number(p.refunded_minor ?? 0);
    if (cumulative <= 0 || !arId) continue;
    // Claimed but not answered: the provider may still refuse it and the claim is given back. Once it is answered
    // (or the sender died) it posts; the sweep looks back further than that.
    if (inFlight.has(p.id)) continue;
    const done = await queryOne<{ s: string | null }>(
      `SELECT SUM(l.debit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
        WHERE e.user_id = $1 AND e.source_kind = 'refund' AND e.source_id = $2 AND l.account_id = $3`,
      [dataId, p.id, arId]
    );
    const already = Number(done?.s ?? 0);
    if (cumulative > already) {
      // What was given as store credit is owed to the card; a gift card payment goes back there anyway.
      let toCard = 0;
      const credit = p.provider === "gift_card" ? 0 : Number(p.store_credit_minor ?? 0);
      const liability = map.get("gift_card_liability");
      if (credit > 0 && liability) {
        const booked = await queryOne<{ s: string | null }>(
          `SELECT SUM(l.credit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
            WHERE e.user_id = $1 AND e.source_kind = 'refund' AND e.source_id = $2 AND l.account_id = $3`,
          [dataId, p.id, liability]
        );
        toCard = Math.max(0, Math.min(cumulative - already, credit - Number(booked?.s ?? 0)));
      }
      res = add(res, await post(dataId, refundEntry({
        id: p.id, invoice_number: inv.number, date: toYmd(p.refunded_at ?? new Date()), currency: p.currency, amount_minor: cumulative - already,
        provider: p.provider, contact_id: inv.contact_id, fx, cumulative_minor: cumulative, from_minor: already, store_credit_minor: toCard,
      }), ctx, rate));
    }
  }
  return res;
}

export async function syncCreditNote(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("credit_notes"))) return zero();
  const cn = await queryOne<{ id: string; number: string; status: string; currency: string; contact_id: string | null; invoice_id: string | null; subtotal_minor: string; tax_minor: string; total_minor: string; tax_breakdown: string | null; issued_at: string | Date | null; created_at: string | Date }>(
    `SELECT id, number, status, currency, contact_id, invoice_id, subtotal_minor, tax_minor, total_minor, tax_breakdown, issued_at, created_at FROM credit_notes WHERE user_id = $1 AND id = $2`,
    [dataId, id]
  );
  if (!cn || cn.status === "draft") return zero();
  return post(dataId, creditNoteEntry({
    id: cn.id, number: cn.number, date: toYmd(cn.issued_at ?? cn.created_at), currency: cn.currency, contact_id: cn.contact_id,
    subtotal_minor: Number(cn.subtotal_minor), tax_minor: Number(cn.tax_minor), total_minor: Number(cn.total_minor),
    breakdown: parseBreakdown(cn.tax_breakdown).map((b) => ({ rate_id: b.rate_id, name: b.name, tax_minor: b.tax_minor })),
  }), ctx);
}

/* ─── expenses, supplier bills ─────────────────────────────────────────── */

/** Claim lines behind expenses, by expense id. The stored item id works from the moment the expense exists; older rows are found by the link on the line. */
async function claimLineFor(dataId: string, expenseId: string, claimItemId: string | null): Promise<{ id: string; paid_by: string; claim_id: string } | null> {
  if (!(await tableExists("expense_claim_items"))) return null;
  return queryOne<{ id: string; paid_by: string; claim_id: string }>(
    `SELECT id, paid_by, claim_id FROM expense_claim_items WHERE user_id = $1 AND (id = $2 OR expense_id = $3) ORDER BY CASE WHEN id = $2 THEN 0 ELSE 1 END LIMIT 1`,
    [dataId, claimItemId ?? "", expenseId]
  );
}

export async function syncExpense(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const e = await queryOne<{ id: string; category: string; vendor: string | null; description: string | null; amount_minor: string; tax_minor: string; currency: string; spent_at: string | Date; ref_kind: string | null; claim_item_id: string | null }>(
    `SELECT id, category, vendor, description, amount_minor, tax_minor, currency, spent_at, ref_kind, claim_item_id FROM expenses WHERE user_id = $1 AND id = $2`,
    [dataId, id]
  );
  // Bill payments also write an expense row (category purchases, ref_kind bill) for job costing: the bill payment posts the cash, not the expense.
  if (!e || e.ref_kind === "bill") return zero();
  const item = await claimLineFor(dataId, e.id, e.claim_item_id);
  return post(dataId, expenseEntry({ id: e.id, date: toYmd(e.spent_at), currency: e.currency, category: e.category, amount_minor: Number(e.amount_minor), tax_minor: Number(e.tax_minor), vendor: e.vendor, description: e.description, owed_to_employee: item ? item.paid_by !== "company_card" : false }), ctx);
}

/**
 * An approved claim: its expenses credit the employee liability, a later card match moves the line off it, and
 * the paid reimbursement clears exactly what is still owed. Claims posted before the liability existed credited
 * the bank directly, so nothing is owed for them and their reimbursement posts nothing.
 */
export async function syncExpenseClaim(dataId: string, claimId: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("expense_claims"))) return zero();
  const c = await queryOne<{ id: string; title: string; status: string; currency: string; paid_at: string | Date | null; method: string | null }>(
    `SELECT c.id, c.title, c.status, c.currency, c.paid_at, r.method FROM expense_claims c LEFT JOIN expense_reimbursements r ON r.id = c.reimbursement_id AND r.user_id = c.user_id WHERE c.user_id = $1 AND c.id = $2`,
    [dataId, claimId]
  );
  if (!c || (c.status !== "approved" && c.status !== "paid")) return zero();
  const items = await query<{ expense_id: string; paid_by: string; amount_minor: string; tax_minor: string }>(
    `SELECT i.expense_id, i.paid_by, e.amount_minor, e.tax_minor FROM expense_claim_items i JOIN expenses e ON e.id = i.expense_id AND e.user_id = i.user_id WHERE i.user_id = $1 AND i.claim_id = $2 AND i.status = 'approved' LIMIT 500`,
    [dataId, claimId]
  );
  let res = zero();
  for (const i of items) res = add(res, await syncExpense(dataId, i.expense_id, ctx));
  const payable = (await accountKeyMap(dataId)).get("employee_payable");
  if (!payable || items.length === 0) return res;
  const owed = async (kinds: readonly string[], ids: readonly string[]): Promise<Map<string, number>> => {
    const rows = await query<{ source_id: string; s: string }>(
      `SELECT e.source_id, SUM(l.credit_minor - l.debit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
        WHERE e.user_id = $1 AND e.status = 'posted' AND e.source_kind = ANY($2::text[]) AND e.source_id = ANY($3::text[]) AND l.account_id = $4 GROUP BY e.source_id`,
      [dataId, kinds, ids, payable]
    );
    return new Map(rows.map((r) => [r.source_id, Number(r.s)]));
  };
  const ids = items.map((i) => i.expense_id);
  const before = await owed(["expense", "expense_reclass"], ids);
  const moves = await query<{ source_id: string; n: string }>(`SELECT source_id, COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND source_kind = 'expense_reclass' AND source_id = ANY($2::text[]) GROUP BY source_id`, [dataId, ids]);
  const count = new Map(moves.map((m) => [m.source_id, Number(m.n)]));
  if (c.status === "approved") {
    for (const i of items) {
      const now = before.get(i.expense_id) ?? 0;
      const want = i.paid_by === "company_card" ? 0 : Number(i.amount_minor) + Number(i.tax_minor);
      // Only lines the liability already knows are moved; an entry from before it existed stays as it was posted.
      if (now === want || (now === 0 && !count.has(i.expense_id))) continue;
      res = add(res, await post(dataId, expenseReclassEntry({ id: i.expense_id, date: toYmd(new Date()), currency: c.currency, owed_minor: want - now, n: count.get(i.expense_id) ?? 0 }), ctx));
    }
    return res;
  }
  const total = [...(await owed(["expense", "expense_reclass"], ids)).values()].reduce((a, b) => a + b, 0);
  const cleared = -((await owed(["claim_payment"], [claimId])).get(claimId) ?? 0);
  if (total <= cleared) return res;
  const { fx, rate } = await settlementFx(dataId, ctx, c.currency, await findBySource(dataId, "expense", ids[0], ""));
  return add(res, await post(dataId, claimPaymentEntry({ id: claimId, title: c.title, date: toYmd(c.paid_at ?? new Date()), currency: c.currency, amount_minor: total - cleared, from_minor: cleared, method: c.method, fx }), ctx, rate));
}

export async function syncBill(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("supplier_bills"))) return zero();
  const b = await queryOne<{ id: string; number: string; status: string; currency: string; items: string | null; subtotal_minor: string; tax_minor: string; total_minor: string; issued_at: string | Date | null; created_at: string | Date; purchase_order_id: string | null; supplier_name: string | null }>(
    `SELECT b.id, b.number, b.status, b.currency, b.items, b.subtotal_minor, b.tax_minor, b.total_minor, b.issued_at, b.created_at, b.purchase_order_id, s.name AS supplier_name
       FROM supplier_bills b LEFT JOIN suppliers s ON s.id = b.supplier_id AND s.user_id = b.user_id WHERE b.user_id = $1 AND b.id = $2`,
    [dataId, id]
  );
  if (!b || b.status === "draft") return zero();
  let res = zero();
  const issue = await issueState(dataId, "bill", b.id);
  if (b.status === "void" && issue.live) {
    await reverseEntry(dataId, issue.live.id, { entry_date: toYmd(new Date()), memo: `Bill ${b.number} voided`, onClosed: "next_open", silent: ctx.silent, ignoreBankMatch: true });
    res.posted += 1;
  }
  const lines = parsePoLines(b.items);
  const stocked = new Set<string>();
  const pids = lines.map((l) => l.product_id).filter((x): x is string => Boolean(x));
  if (b.purchase_order_id && pids.length > 0) {
    const rows = await query<{ id: string }>(`SELECT id FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND track_stock = TRUE`, [dataId, pids]).catch(() => []);
    for (const r of rows) stocked.add(r.id);
  }
  const rule = b.status === "void" || !issue.nextKey ? null : billEntry({
    id: b.id, number: b.number, date: toYmd(b.issued_at ?? b.created_at), currency: b.currency, supplier: b.supplier_name,
    subtotal_minor: Number(b.subtotal_minor), tax_minor: Number(b.tax_minor), total_minor: Number(b.total_minor),
    lines: lines.map((l) => ({ description: l.description, amount_minor: Math.round(l.qty * l.unit_minor), stocked: Boolean(l.product_id && stocked.has(l.product_id)) })),
  });
  if (rule && issue.nextKey) {
    if (issue.nextKey !== "issue") rule.entry_date = toYmd(new Date());
    rule.source_event_id = issue.nextKey;
    res = add(res, await post(dataId, rule, ctx));
  }
  const booked = (await issueState(dataId, "bill", b.id)).booked;
  const pays = await query<{ id: string; amount_minor: string; currency: string; paid_at: string | Date }>(
    `SELECT id, amount_minor, currency, paid_at FROM bill_payments WHERE user_id = $1 AND bill_id = $2 ORDER BY paid_at ASC LIMIT 500`,
    [dataId, b.id]
  );
  for (const p of pays) {
    const { fx, rate } = await settlementFx(dataId, ctx, p.currency, booked);
    res = add(res, await post(dataId, billPaymentEntry({ id: p.id, bill_number: b.number, date: toYmd(p.paid_at), currency: p.currency, amount_minor: Number(p.amount_minor), fx }), ctx, rate));
  }
  if (b.status !== "void") res = add(res, await settlePurchaseFx(dataId, b.id, ctx));
  return res;
}

/* ─── exchange differences on purchases ────────────────────────────────── */

/**
 * A foreign-currency purchase booked at more than one rate (goods received at one, billed or returned at another)
 * leaves a base-currency remainder on payables or goods-received-not-invoiced although nothing is left on them in the
 * purchase's own currency. That remainder is an exchange gain or loss. Each account is moved only once it is settled
 * in the purchase currency; running this again finds nothing left to move.
 */
async function settlePurchaseFx(dataId: string, billId: string, ctx: SyncContext): Promise<SyncResult> {
  const bill = await queryOne<{ id: string; number: string; currency: string; purchase_order_id: string | null }>(
    `SELECT id, number, currency, purchase_order_id FROM supplier_bills WHERE user_id = $1 AND id = $2 AND status NOT IN ('draft', 'void')`,
    [dataId, billId]
  );
  if (!bill || bill.currency.toUpperCase() === ctx.settings.base_currency) return zero();
  let res = zero();
  const accounts = await accountKeyMap(dataId);
  const notes = await tableExists("supplier_debit_notes");
  const sources: Array<{ key: "ap" | "grni"; where: string; ref: string }> = [
    {
      key: "ap",
      ref: bill.id,
      where: `(e.source_kind IN ('bill', 'fx_difference') AND e.source_id = $4)
          OR (e.source_kind = 'bill_payment' AND e.source_id IN (SELECT id FROM bill_payments WHERE user_id = $1 AND bill_id = $4))
          ${notes ? `OR (e.source_kind = 'debit_note' AND e.source_id IN (SELECT id FROM supplier_debit_notes WHERE user_id = $1 AND bill_id = $4))` : ""}`,
    },
  ];
  if (bill.purchase_order_id) {
    sources.push({
      key: "grni",
      ref: bill.purchase_order_id,
      where: `(e.source_kind = 'stock' AND e.source_id IN (SELECT id FROM stock_movements WHERE user_id = $1 AND ref_kind = 'purchase_order' AND ref_id = $4))
          OR (e.source_kind IN ('bill', 'fx_difference') AND e.source_id IN (SELECT id FROM supplier_bills WHERE user_id = $1 AND purchase_order_id = $4))`,
    });
  }
  for (const s of sources) {
    const account = accounts.get(s.key);
    if (!account) continue;
    const t = await queryOne<{ own: string | null; base: string | null; foreign_lines: string | null; moved: string | null }>(
      `SELECT SUM(l.debit_minor - l.credit_minor) AS own, SUM(l.base_debit_minor - l.base_credit_minor) AS base,
              COUNT(*) FILTER (WHERE l.currency <> $3) AS foreign_lines, COUNT(*) FILTER (WHERE e.source_kind = 'fx_difference') AS moved
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
        WHERE l.user_id = $1 AND l.account_id = $2 AND (${s.where})`,
      [dataId, account, bill.currency.toUpperCase(), s.ref]
    );
    const base = Number(t?.base ?? 0);
    if (!base || Number(t?.own ?? 0) !== 0 || Number(t?.foreign_lines ?? 0) !== 0) continue;
    const memo = `Exchange difference on bill ${bill.number}`;
    res = add(res, await post(dataId, {
      source_kind: "fx_difference", source_id: bill.id, source_event_id: `${s.key}:${Number(t?.moved ?? 0) + 1}`,
      entry_date: toYmd(new Date()), currency: bill.currency, memo,
      lines: [
        { account: s.key, debit: 0, credit: 0, base_debit: base < 0 ? -base : 0, base_credit: base > 0 ? base : 0, memo },
        { account: "fx_gain_loss", debit: 0, credit: 0, base_debit: base > 0 ? base : 0, base_credit: base < 0 ? -base : 0, memo: base > 0 ? "Realised FX loss" : "Realised FX gain" },
      ],
    }, ctx));
  }
  return res;
}

/* ─── inventory ────────────────────────────────────────────────────────── */

/**
 * Stock movements at weighted average cost: receipts against a PO use that
 * PO line's unit cost (the amount the bill debited to goods-received), every
 * other movement the product's current weighted-average cost.
 */
export async function syncStockMovement(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const m = await queryOne<{ id: string; product_id: string; kind: string; qty: number; ref_kind: string | null; ref_id: string | null; note: string | null; created_at: string | Date; cost_minor: string | null; currency: string | null; name: string | null; track_stock: boolean | null }>(
    `SELECT m.id, m.product_id, m.kind, m.qty, m.ref_kind, m.ref_id, m.note, m.created_at, p.cost_minor, p.currency, p.name, p.track_stock
       FROM stock_movements m LEFT JOIN products p ON p.id = m.product_id AND p.user_id = m.user_id WHERE m.user_id = $1 AND m.id = $2`,
    [dataId, id]
  );
  if (!m || !["receive", "consume", "adjust"].includes(m.kind)) return zero();
  let unit = Number(m.cost_minor ?? 0);
  let currency = m.currency ?? ctx.settings.base_currency;
  if (m.kind === "receive" && m.ref_kind === "purchase_order" && m.ref_id) {
    const po = await queryOne<{ items: string | null; currency: string | null }>(`SELECT items, currency FROM purchase_orders WHERE user_id = $1 AND id = $2`, [dataId, m.ref_id]).catch(() => null);
    const line = parsePoLines(po?.items).find((l) => l.product_id === m.product_id);
    if (line) {
      // Same currency and same value as the bill that clears goods-received-not-invoiced: the bill clears it at the
      // price without tax, so a tax-inclusive price is taken to its net unit here too.
      unit = await receiptUnitForLedger(dataId, line);
      currency = po?.currency ?? currency;
    }
  }
  let res = await post(dataId, stockEntry({ id: m.id, kind: m.kind, qty: Number(m.qty), unit_cost_minor: unit, currency, date: toYmd(m.created_at), ref_kind: m.kind === "receive" && m.ref_kind === "manual" && m.note === OPENING_STOCK_NOTE ? "opening" : m.ref_kind, product_name: m.name }), ctx);
  // A delivery booked after its bill may be what settles goods-received-not-invoiced in a foreign currency.
  if (m.kind === "receive" && m.ref_kind === "purchase_order" && m.ref_id && currency.toUpperCase() !== ctx.settings.base_currency && (await tableExists("supplier_bills"))) {
    for (const b of await query<{ id: string }>(`SELECT id FROM supplier_bills WHERE user_id = $1 AND purchase_order_id = $2`, [dataId, m.ref_id])) {
      res = add(res, await settlePurchaseFx(dataId, b.id, ctx));
    }
  }
  return res;
}

/**
 * Books the stock movements of these products that are not posted yet. A movement carries no cost of its own: the
 * journal takes the product's cost when it posts it, so this has to run before anything changes that cost, or goods
 * sold at the old cost are expensed at the new one and the inventory account drifts away from the shelf.
 * Never throws: the change it precedes must not fail because of the books (the sweep still posts what is left).
 */
export async function postStockBeforeRecost(dataId: string, productIds: string[]): Promise<void> {
  if (productIds.length === 0) return;
  try {
    if (!(await tableExists("ledger_settings"))) return;
    const settings = await getLedgerSettings(dataId);
    if (!settings.enabled) return;
    const ctx: SyncContext = { settings, from: settings.start_date ?? "0000-01-01" };
    const waiting = await query<{ id: string }>(
      `SELECT m.id FROM stock_movements m
        WHERE m.user_id = $1 AND m.product_id = ANY($2::text[]) AND m.kind IN ('receive', 'consume', 'adjust') AND m.created_at >= $3::date
          AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.user_id = m.user_id AND e.source_kind = 'stock' AND e.source_id = m.id)
        ORDER BY m.created_at ASC, m.id ASC LIMIT 2000`,
      [dataId, productIds, ctx.from === "0000-01-01" ? "1970-01-01" : ctx.from]
    );
    for (const m of waiting) await syncStockMovement(dataId, m.id, ctx);
  } catch (err) {
    console.error("[ledger] stock could not be booked before its cost changed:", err);
  }
}

/* ─── supplier returns ─────────────────────────────────────────────────── */

/** A debit note (goods returned to a supplier): normally posted when it is made; this posts one made while bookkeeping was off, or whose posting failed. */
export async function syncDebitNote(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("supplier_debit_notes"))) return zero();
  if (await findBySource(dataId, "debit_note", id, "issue")) return { posted: 0, skipped: 1, errors: 0 };
  const res = await post(dataId, await debitNoteRuleForId(dataId, id), ctx);
  if (!res.posted) return res;
  const note = await queryOne<{ bill_id: string | null }>(`SELECT bill_id FROM supplier_debit_notes WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return note?.bill_id ? add(res, await settlePurchaseFx(dataId, note.bill_id, ctx)) : res;
}

/* ─── gift cards ───────────────────────────────────────────────────────── */

/** Cards whose value is already owed in the books when issued: sold ones, and store credit for returned goods. */
const isOwed = (issuedVia: string | null) => issuedVia === "storefront" || issuedVia === "store_credit";

export async function syncGiftCardLedger(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const g = await queryOne<{ id: string; gift_card_id: string; kind: string; amount_minor: string; created_at: string | Date; currency: string | null; issued_via: string | null }>(
    `SELECT g.id, g.gift_card_id, g.kind, g.amount_minor, g.created_at, c.currency, c.issued_via FROM gift_card_ledger g LEFT JOIN gift_cards c ON c.id = g.gift_card_id AND c.user_id = g.user_id
      WHERE g.user_id = $1 AND g.id = $2`,
    [dataId, id]
  );
  if (!g) return zero();
  const rule = giftCardEntry({ id: g.id, kind: g.kind, amount_minor: Number(g.amount_minor), currency: g.currency ?? ctx.settings.base_currency, date: toYmd(g.created_at), sold: isOwed(g.issued_via) });
  // A card is voided once: the same key as cards voided before the ledger row existed (syncGiftCardClosed).
  if (rule && g.kind === "void") {
    // Expiry already released the balance of a card that expired before it was voided.
    if (await findBySource(dataId, "gift_card", g.gift_card_id, "expire")) return zero();
    rule.source_id = g.gift_card_id;
    rule.source_event_id = "void";
  }
  return post(dataId, rule, ctx);
}

/** Expiry flips the card status without a ledger row, and so did voids before they wrote one: release the remaining balance once. */
export async function syncGiftCardClosed(dataId: string, cardId: string, ctx: SyncContext): Promise<SyncResult> {
  const c = await queryOne<{ id: string; status: string; balance_minor: string; currency: string; updated_at: string | Date; issued_via: string | null }>(`SELECT id, status, balance_minor, currency, updated_at, issued_via FROM gift_cards WHERE user_id = $1 AND id = $2`, [dataId, cardId]);
  if (!c || (c.status !== "expired" && c.status !== "void") || Number(c.balance_minor) <= 0) return zero();
  const kind = c.status === "void" ? "void" : "expire";
  if (kind === "void") {
    // Expired first, or voided with a ledger row: the balance left the liability then (a later refund onto the card is still owed).
    const done = await queryOne<{ id: string }>(`SELECT id FROM gift_card_ledger WHERE user_id = $1 AND gift_card_id = $2 AND kind = 'void' LIMIT 1`, [dataId, cardId]);
    if (done || (await findBySource(dataId, "gift_card", cardId, "expire"))) return zero();
  }
  const rule = giftCardEntry({ id: c.id, kind, amount_minor: -Number(c.balance_minor), currency: c.currency, date: toYmd(c.updated_at), sold: isOwed(c.issued_via) });
  if (rule) rule.source_event_id = kind;
  return post(dataId, rule, ctx);
}

/* ─── point of sale ────────────────────────────────────────────────────── */

interface TenderRow { method: string; amount_minor: string | number }

/** A completed till sale (POS orders have no invoice): revenue, tax, tips and cash rounding against its tenders. A void mirrors it. */
export async function syncPosSale(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("pos_sales"))) return zero();
  const s = await queryOne<{ id: string; number: string | null; status: string; contact_id: string | null; currency: string; tax_breakdown: string | null; tax_minor: string; tip_minor: string; rounding_minor: string; total_minor: string; completed_at: string | Date | null; created_at: string | Date; voided_at: string | Date | null }>(
    `SELECT id, number, status, contact_id, currency, tax_breakdown, tax_minor, tip_minor, rounding_minor, total_minor, completed_at, created_at, voided_at FROM pos_sales WHERE user_id = $1 AND id = $2`,
    [dataId, id]
  );
  if (!s || !["completed", "refunded", "partially_refunded", "voided"].includes(s.status)) return zero();
  const entry = await findBySource(dataId, "pos_sale", s.id, "");
  if (s.status === "voided") {
    if (!entry || entry.status !== "posted") return zero();
    await reverseEntry(dataId, entry.id, { entry_date: toYmd(s.voided_at ?? new Date()), memo: `POS sale ${s.number ?? ""} voided`, onClosed: "next_open", silent: ctx.silent, ignoreBankMatch: true });
    return { posted: 1, skipped: 0, errors: 0 };
  }
  if (entry) return { posted: 0, skipped: 1, errors: 0 };
  const tenders = await query<TenderRow>(`SELECT method, amount_minor FROM pos_payments WHERE user_id = $1 AND sale_id = $2`, [dataId, s.id]);
  // Gift cards sold at the till are owed to whoever holds them, not revenue.
  const { giftCardMinorForPosSale } = await import("@/lib/pos/giftcards");
  const giftCards = await giftCardMinorForPosSale(dataId, s.id);
  return post(dataId, posSaleEntry({
    id: s.id, number: s.number, date: toYmd(s.completed_at ?? s.created_at), currency: s.currency, contact_id: s.contact_id,
    tax_minor: Number(s.tax_minor), tip_minor: Number(s.tip_minor), rounding_minor: Number(s.rounding_minor), total_minor: Number(s.total_minor), gift_card_minor: giftCards,
    breakdown: parseBreakdown(s.tax_breakdown).map((b) => ({ rate_id: b.rate_id, name: b.name, tax_minor: b.tax_minor })),
    tenders: tenders.map((t) => ({ method: t.method, amount_minor: Number(t.amount_minor) })),
  }), ctx);
}

export async function syncPosRefund(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const r = await queryOne<{ id: string; amount_minor: string; tax_minor: string; tenders: string | null; created_at: string | Date; number: string | null; currency: string }>(
    `SELECT r.id, r.amount_minor, r.tax_minor, r.tenders, r.created_at, s.number, s.currency FROM pos_refunds r JOIN pos_sales s ON s.id = r.sale_id AND s.user_id = r.user_id WHERE r.user_id = $1 AND r.id = $2`,
    [dataId, id]
  );
  if (!r) return zero();
  const { parseTenders } = await import("@/lib/pos/reports");
  return post(dataId, posRefundEntry({ id: r.id, sale_number: r.number, date: toYmd(r.created_at), currency: r.currency, amount_minor: Number(r.amount_minor), tax_minor: Number(r.tax_minor), tenders: parseTenders(r.tenders) }), ctx);
}

/** A pay-in, pay-out or safe drop: one entry per movement row. */
export async function syncPosCashMovement(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const m = await queryOne<{ id: string; kind: string; amount_minor: string; reason: string | null; created_at: string | Date; currency: string | null }>(
    `SELECT m.id, m.kind, m.amount_minor, m.reason, m.created_at, r.currency FROM pos_cash_movements m JOIN pos_sessions s ON s.id = m.session_id AND s.user_id = m.user_id LEFT JOIN pos_registers r ON r.id = s.register_id AND r.user_id = s.user_id WHERE m.user_id = $1 AND m.id = $2`,
    [dataId, id]
  );
  if (!m) return zero();
  return post(dataId, posCashEntry({ id: m.id, kind: m.kind, amount_minor: Number(m.amount_minor), reason: m.reason, date: toYmd(m.created_at), currency: m.currency ?? ctx.settings.base_currency }), ctx);
}

/**
 * A till session: the float it opened with (against what the last counted session left in the drawer) and the
 * variance it closed with. A register's first posted session brings its whole float in from the bank.
 */
export async function syncPosSession(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const s = await queryOne<{ id: string; register_id: string; status: string; opened_at: string | Date; closed_at: string | Date | null; opening_float_minor: string; variance_minor: string | null; counted: boolean; name: string | null; currency: string | null }>(
    `SELECT (s.z_report IS NOT NULL OR s.closed_at < NOW() - INTERVAL '5 minutes') AS counted, s.id, s.register_id, s.status, s.opened_at, s.closed_at, s.opening_float_minor, s.variance_minor, r.name, r.currency FROM pos_sessions s LEFT JOIN pos_registers r ON r.id = s.register_id AND r.user_id = s.user_id WHERE s.user_id = $1 AND s.id = $2`,
    [dataId, id]
  );
  if (!s) return zero();
  const currency = s.currency ?? ctx.settings.base_currency;
  const prev = await queryOne<{ id: string; counted: string | null; opened: string | Date }>(
    `SELECT id, counted_cash_minor AS counted, opened_at AS opened FROM pos_sessions WHERE user_id = $1 AND register_id = $2 AND status = 'closed' AND id <> $3 AND opened_at < (SELECT opened_at FROM pos_sessions WHERE id = $3 AND user_id = $1) ORDER BY opened_at DESC LIMIT 1`,
    [dataId, s.register_id, s.id]
  );
  // Cash of a session from before the books started, or posted straight to the bank before tills had their own account, is not on the drawer account.
  const direct = prev
    ? await queryOne<{ id: string }>(
        `SELECT e.id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id AND l.user_id = e.user_id JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
          WHERE e.user_id = $1 AND e.source_kind = 'pos_sale' AND a.system_key = 'bank' AND e.source_id IN (SELECT id FROM pos_sales WHERE user_id = $1 AND session_id = $2) LIMIT 1`,
        [dataId, prev.id]
      )
    : null;
  const left = prev && !direct && toYmd(prev.opened) >= ctx.from ? Number(prev.counted ?? 0) : 0;
  let res = await post(dataId, posFloatEntry({ id: s.id, register: s.name, date: toYmd(s.opened_at), currency, delta_minor: Number(s.opening_float_minor) - left }), ctx);
  // The Z report is written last: until then the close is still settling its figures.
  if (s.status === "closed" && s.counted) res = add(res, await post(dataId, posVarianceEntry({ id: s.id, register: s.name, date: toYmd(s.closed_at ?? new Date()), currency, variance_minor: Number(s.variance_minor ?? 0) }), ctx));
  return res;
}

/* ─── donations ────────────────────────────────────────────────────────── */

/** Donations carry no invoice: the gift posts once, its refund once. */
export async function syncDonation(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("fund_donations"))) return zero();
  const d = await queryOne<{ id: string; status: string; method: string; currency: string; contact_id: string | null; total_minor: string; received_at: string | Date | null; created_at: string | Date; refunded_at: string | Date | null }>(
    `SELECT id, status, method, currency, contact_id, total_minor, received_at, created_at, refunded_at FROM fund_donations WHERE user_id = $1 AND id = $2`,
    [dataId, id]
  );
  if (!d || (d.status !== "succeeded" && d.status !== "refunded")) return zero();
  const base = { id: d.id, currency: d.currency, method: d.method, total_minor: Number(d.total_minor), contact_id: d.contact_id };
  let res = await post(dataId, donationEntry({ ...base, date: toYmd(d.received_at ?? d.created_at) }), ctx);
  // A claimed refund (status flipped, provider not confirmed yet) has no refunded_at: it can still be released.
  if (d.status === "refunded" && d.refunded_at) res = add(res, await post(dataId, donationRefundEntry({ ...base, date: toYmd(d.refunded_at) }), ctx));
  return res;
}

/* ─── deposits ─────────────────────────────────────────────────────────── */

/** Money received, refunded or kept on a customer deposit: one entry per movement row. */
export async function syncDepositMovement(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("deposit_movements"))) return zero();
  const m = await queryOne<{ id: string; kind: string; amount_minor: string; currency: string; provider: string | null; created_at: string | Date; label: string; contact_id: string | null }>(
    `SELECT m.id, m.kind, m.amount_minor, m.currency, m.provider, m.created_at, d.label, d.contact_id FROM deposit_movements m JOIN deposits d ON d.id = m.deposit_id AND d.user_id = m.user_id WHERE m.user_id = $1 AND m.id = $2`,
    [dataId, id]
  );
  if (!m) return zero();
  return post(dataId, depositEntry({ id: m.id, kind: m.kind, label: m.label, date: toYmd(m.created_at), currency: m.currency, amount_minor: Number(m.amount_minor), provider: m.provider, contact_id: m.contact_id }), ctx);
}

/* ─── fixed assets ─────────────────────────────────────────────────────── */

/** One entry per posted depreciation row (asset + month), dated on the month's last day. */
export async function syncDepreciation(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("asset_depreciation"))) return zero();
  const d = await queryOne<{ id: string; period_key: string; amount_minor: string; currency: string; name: string | null; code: string | null }>(
    `SELECT d.id, d.period_key, d.amount_minor, d.currency, a.name, a.code FROM asset_depreciation d LEFT JOIN assets a ON a.id = d.asset_id AND a.user_id = d.user_id WHERE d.user_id = $1 AND d.id = $2`,
    [dataId, id]
  );
  if (!d) return zero();
  return post(dataId, depreciationEntry({ id: d.id, asset: [d.code, d.name].filter(Boolean).join(" ") || "asset", period_key: d.period_key, date: periodEnd(d.period_key), currency: d.currency, amount_minor: Number(d.amount_minor) }), ctx);
}

/* ─── property ─────────────────────────────────────────────────────────── */

/** A deposit handed back (bank, cash or provider). Deductions are invoice payments and post there. */
export async function syncPropertyDepositEntry(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("prop_deposit_entries"))) return zero();
  const e = await queryOne<{ id: string; kind: string; status: string; amount_minor: string; currency: string; method: string; updated_at: string | Date; contact_id: string | null }>(
    `SELECT e.id, e.kind, e.status, e.amount_minor, e.currency, e.method, e.updated_at, d.contact_id FROM prop_deposit_entries e JOIN prop_deposits d ON d.id = e.deposit_id AND d.user_id = e.user_id WHERE e.user_id = $1 AND e.id = $2`,
    [dataId, id]
  );
  if (!e || e.status !== "done" || e.kind !== "refund") return zero();
  // Through the provider: the deposit invoice carries a payment from the deposit, which posts the same movement.
  if (e.method === "provider" && (await queryOne<{ id: string }>(`SELECT p.id FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.user_id = $1 AND p.provider = 'security_deposit' AND p.provider_ref = $2 LIMIT 1`, [dataId, `dep_${e.id}`]))) return zero();
  return post(dataId, propertyDepositEntry({ id: e.id, date: toYmd(e.updated_at), currency: e.currency, amount_minor: Number(e.amount_minor), method: e.method, contact_id: e.contact_id }), ctx);
}

/** A closed owner statement: its month's net, dated on the last day of the month. */
export async function syncOwnerStatement(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("prop_owner_statements"))) return zero();
  const s = await queryOne<{ id: string; period_key: string; currency: string; net_minor: string; owner_name: string | null }>(`SELECT s.id, s.period_key, s.currency, s.net_minor, o.name AS owner_name FROM prop_owner_statements s LEFT JOIN prop_owners o ON o.id = s.owner_id AND o.user_id = s.user_id WHERE s.user_id = $1 AND s.id = $2`, [dataId, id]);
  if (!s) return zero();
  return post(dataId, ownerStatementEntry({ id: s.id, date: periodEnd(s.period_key), currency: s.currency, net_minor: Number(s.net_minor), label: `${s.period_key} ${s.owner_name ?? ""}`.trim() }), ctx);
}

export async function syncOwnerPayout(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("prop_payouts"))) return zero();
  const p = await queryOne<{ id: string; amount_minor: string; currency: string; paid_on: string; owner_name: string | null }>(`SELECT y.id, y.amount_minor, y.currency, y.paid_on::text AS paid_on, o.name AS owner_name FROM prop_payouts y LEFT JOIN prop_owners o ON o.id = y.owner_id AND o.user_id = y.user_id WHERE y.user_id = $1 AND y.id = $2`, [dataId, id]);
  if (!p) return zero();
  return post(dataId, ownerPayoutEntry({ id: p.id, date: p.paid_on, currency: p.currency, amount_minor: Number(p.amount_minor), label: p.owner_name ?? "owner" }), ctx);
}

/* ─── payroll ──────────────────────────────────────────────────────────── */

/** Accrue gross pay from the payroll export for a date range (one entry per currency; idempotent per range). */
export async function postPayroll(dataId: string, range: { from: string; to: string }): Promise<SyncResult> {
  const settings = await getLedgerSettings(dataId);
  if (!settings.enabled) throw new LedgerError(409, "bookkeeping_disabled", "Turn on bookkeeping first");
  const { payrollExport } = await import("@/lib/workforce/payroll");
  if (await tableExists("pay_runs")) {
    // Approved pay runs post their own gross pay; accruing the same days again would count it twice.
    const run = await queryOne<{ number: number }>(`SELECT number FROM pay_runs WHERE user_id = $1 AND status = 'approved' AND period_from <= $3::date AND period_to >= $2::date LIMIT 1`, [dataId, range.from, range.to]);
    if (run) throw new LedgerError(409, "pay_run_approved", `Pay run ${run.number} is approved for these dates and is already in the books`);
  }
  const exp = await payrollExport(dataId, range);
  let res = zero();
  const ctx: SyncContext = { settings, from: "0000-01-01" };
  for (const [currency, gross] of Object.entries(exp.totals.gross_by_currency)) {
    res = add(res, await post(dataId, payrollEntry({ from: range.from, to: range.to, currency, gross_minor: gross }), ctx));
  }
  return res;
}

/** Gross pay of an approved pay run: one entry per currency, keyed by the run. Skipped when the same dates were accrued by hand. */
export async function syncPayRun(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("pay_runs"))) return zero();
  const r = await queryOne<{ number: number; period_from: string; period_to: string; totals: string }>(`SELECT number, period_from::text AS period_from, period_to::text AS period_to, totals FROM pay_runs WHERE user_id = $1 AND id = $2 AND status = 'approved'`, [dataId, id]);
  if (!r) return zero();
  let res = zero();
  for (const [currency, gross] of Object.entries(JSON.parse(r.totals) as Record<string, number>)) {
    const manual = await queryOne<{ id: string }>(
      `SELECT id FROM journal_entries WHERE user_id = $1 AND source_kind = 'payroll' AND status = 'posted' AND source_id NOT LIKE 'run:%' AND split_part(source_id, ':', 3) = $2 AND split_part(source_id, ':', 1) <= $4 AND split_part(source_id, ':', 2) >= $3 LIMIT 1`,
      [dataId, currency, r.period_from, r.period_to]
    );
    if (manual) {
      res = add(res, { posted: 0, skipped: 1, errors: 0 });
      continue;
    }
    const entry = payrollEntry({ from: r.period_from, to: r.period_to, currency, gross_minor: Number(gross) || 0 });
    res = add(res, await post(dataId, entry ? { ...entry, source_id: `run:${id}:${currency}`, memo: `Pay run ${r.number}: ${r.period_from} to ${r.period_to}` } : null, ctx));
  }
  return res;
}

/** Post an approved pay run straight away; null when bookkeeping is off (the event consumer and sweep stay idempotent). */
export async function postPayRun(dataId: string, id: string): Promise<SyncResult | null> {
  const settings = await getLedgerSettings(dataId);
  if (!settings.enabled) return null;
  return syncPayRun(dataId, id, { settings, from: settings.start_date ?? "0000-01-01" });
}

/* ─── sales commissions ────────────────────────────────────────────────── */

/** One approved statement: the accrual once, its payment once. Statements are frozen on approval, so the amount never changes. */
export async function syncCommission(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  if (!(await tableExists("sales_commission_statements"))) return zero();
  const c = await queryOne<{ id: string; period_key: string; currency: string; total_minor: string; status: string; approved_at: string | Date; paid_at: string | Date | null }>(
    `SELECT id, period_key, currency, total_minor, status, approved_at, paid_at FROM sales_commission_statements WHERE user_id = $1 AND id = $2`,
    [dataId, id]
  );
  if (!c) return zero();
  const base = { id: c.id, period: c.period_key, currency: c.currency, amount_minor: Number(c.total_minor) };
  const approvedOn = toYmd(c.approved_at);
  let res = await post(dataId, commissionEntry({ ...base, date: approvedOn }), ctx);
  if (c.status !== "paid" || !c.paid_at) return res;
  const booked = await findBySource(dataId, "commission", c.id, "");
  // Approved before the books began: the liability was never booked here, so its payment is not either.
  if (!booked) return res;
  const { fx, rate } = await settlementFx(dataId, ctx, c.currency, booked);
  res = add(res, await post(dataId, commissionPaymentEntry({ ...base, date: toYmd(c.paid_at), fx }), ctx, rate));
  return res;
}

/* ─── event consumer ───────────────────────────────────────────────────── */

const ENTITY_EVENTS = new Set([
  "invoice.sent", "invoice.paid", "invoice.overdue", "payment.refunded", "credit_note.issued", "expense.created",
  "supplier_bill.created", "supplier_bill.paid", "purchase_order.received", "product.stock_changed", "gift_card.issued",
  "order.paid", "order.cancelled", "return.refunded", "pos.sale_completed", "pos.session_closed", "claim.paid", "donation.received", "asset.depreciation_posted", "deposit.released", "owner.statement_finalised", "owner.paid", "deposit.paid", "deposit.refunded", "deposit.forfeited", "payroll.run_approved",
  "commission.approved", "commission.paid",
]);

export const LEDGER_EVENT_TYPES = [...ENTITY_EVENTS];

interface EventRow { id: string; user_id: string; type: string; entity: string; entity_id: string; data: string | null }

async function syncForEvent(evt: EventRow, ctx: SyncContext): Promise<SyncResult> {
  const d = evt.user_id;
  switch (evt.entity) {
    case "invoice":
      return syncInvoice(d, evt.entity_id, ctx);
    case "credit_note":
      return syncCreditNote(d, evt.entity_id, ctx);
    case "expense":
      return syncExpense(d, evt.entity_id, ctx);
    case "supplier_bill":
      return syncBill(d, evt.entity_id, ctx);
    case "order": {
      const o = await queryOne<{ invoice_id: string | null }>(`SELECT invoice_id FROM orders WHERE user_id = $1 AND id = $2`, [d, evt.entity_id]).catch(() => null);
      if (o?.invoice_id) return syncInvoice(d, o.invoice_id, ctx);
      const sale = await queryOne<{ id: string }>(`SELECT id FROM pos_sales WHERE user_id = $1 AND order_id = $2 LIMIT 1`, [d, evt.entity_id]).catch(() => null);
      return sale ? syncPosSale(d, sale.id, ctx) : zero();
    }
    case "pos_sale":
      return syncPosSale(d, evt.entity_id, ctx);
    case "pos_session": {
      let r = await syncPosSession(d, evt.entity_id, ctx);
      const moves = await query<{ id: string }>(`SELECT id FROM pos_cash_movements WHERE user_id = $1 AND session_id = $2 ORDER BY created_at ASC LIMIT 1000`, [d, evt.entity_id]);
      for (const m of moves) r = add(r, await syncPosCashMovement(d, m.id, ctx));
      return r;
    }
    case "expense_claim":
      return syncExpenseClaim(d, evt.entity_id, ctx);
    case "deposit": {
      const rows = await query<{ id: string }>(`SELECT id FROM deposit_movements WHERE user_id = $1 AND deposit_id = $2 ORDER BY created_at ASC LIMIT 100`, [d, evt.entity_id]);
      let r = zero();
      for (const row of rows) r = add(r, await syncDepositMovement(d, row.id, ctx));
      return r;
    }
    case "prop_deposit_entry":
      return syncPropertyDepositEntry(d, evt.entity_id, ctx);
    case "prop_owner_statement":
      return syncOwnerStatement(d, evt.entity_id, ctx);
    case "prop_payout":
      return syncOwnerPayout(d, evt.entity_id, ctx);
    case "fund_donation":
      return syncDonation(d, evt.entity_id, ctx);
    case "pay_run":
      return syncPayRun(d, evt.entity_id, ctx);
    case "commission_statement":
      return syncCommission(d, evt.entity_id, ctx);
    case "asset": {
      const rows = await query<{ id: string }>(`SELECT id FROM asset_depreciation WHERE user_id = $1 AND asset_id = $2 ORDER BY period_key DESC LIMIT 60`, [d, evt.entity_id]).catch(() => []);
      let r = zero();
      for (const row of rows) r = add(r, await syncDepreciation(d, row.id, ctx));
      return r;
    }
    case "gift_card": {
      const rows = await query<{ id: string }>(`SELECT id FROM gift_card_ledger WHERE user_id = $1 AND gift_card_id = $2 LIMIT 100`, [d, evt.entity_id]).catch(() => []);
      let r = zero();
      for (const row of rows) r = add(r, await syncGiftCardLedger(d, row.id, ctx));
      return r;
    }
    default:
      // purchase_order.received / product.stock_changed / return.refunded: the sweep picks up the movement and payment rows.
      return zero();
  }
}

export interface ProcessResult {
  scanned: number;
  posted: number;
  errors: number;
  swept_orgs: number;
}

/**
 * Cron hook. Consumes new `events` with its own cursor (only for orgs with
 * bookkeeping on) and then sweeps up to `orgs` enabled orgs for changed rows.
 */
export async function processLedgerEvents(limit = 200, opts: { orgs?: number } = {}): Promise<ProcessResult> {
  const out: ProcessResult = { scanned: 0, posted: 0, errors: 0, swept_orgs: 0 };
  if (!(await tableExists("ledger_settings"))) return out;
  const cur = await queryOne<{ name: string }>(`SELECT name FROM ledger_cursors WHERE name = $1`, [CURSOR]);
  if (!cur) {
    await query(`INSERT INTO ledger_cursors (name, last_event_at, last_event_id, updated_at) VALUES ($1, NOW(), '', NOW()) ON CONFLICT (name) DO NOTHING`, [CURSOR]);
  } else {
    // Watermark compared and advanced in SQL: events.created_at keeps microseconds, JS Dates do not.
    const events = await query<EventRow>(
      `SELECT e.id, e.user_id, e.type, e.entity, e.entity_id, e.data
         FROM events e, ledger_cursors c
        WHERE c.name = $1
          AND (e.created_at > COALESCE(c.last_event_at, 'epoch'::timestamptz)
               OR (e.created_at = c.last_event_at AND e.id > COALESCE(c.last_event_id, '')))
        ORDER BY e.created_at ASC, e.id ASC LIMIT $2`,
      [CURSOR, Math.min(Math.max(limit, 1), 1000)]
    );
    out.scanned = events.length;
    const ctxByUser = new Map<string, SyncContext | null>();
    for (const evt of events) {
      if (!ENTITY_EVENTS.has(evt.type)) continue;
      let ctx = ctxByUser.get(evt.user_id);
      if (ctx === undefined) {
        const s = await getLedgerSettings(evt.user_id).catch(() => null);
        ctx = s?.enabled ? { settings: s, from: s.start_date ?? "0000-01-01" } : null;
        ctxByUser.set(evt.user_id, ctx);
      }
      if (!ctx) continue;
      try {
        const r = await syncForEvent(evt, ctx);
        out.posted += r.posted;
        out.errors += r.errors;
      } catch (err) {
        out.errors += 1;
        console.error(`[ledger] event ${evt.type} ${evt.entity_id} failed:`, err);
      }
    }
    if (events.length > 0) {
      const last = events[events.length - 1];
      await query(`UPDATE ledger_cursors SET last_event_at = (SELECT created_at FROM events WHERE id = $2), last_event_id = $2, updated_at = NOW() WHERE name = $1`, [CURSOR, last.id]);
    }
  }
  const orgs = await query<{ user_id: string }>(
    `SELECT user_id FROM ledger_settings WHERE enabled = TRUE ORDER BY last_sweep_at ASC NULLS FIRST LIMIT $1`,
    [Math.min(Math.max(opts.orgs ?? 10, 0), 100)]
  );
  for (const o of orgs) {
    try {
      const r = await sweepOrg(o.user_id);
      out.posted += r.posted;
      out.errors += r.errors;
      out.swept_orgs += 1;
    } catch (err) {
      out.errors += 1;
      console.error(`[ledger] sweep for ${o.user_id} failed:`, err);
    }
  }
  return out;
}

const SWEEP_LIMIT = 300;
const SWEEP_OVERLAP = "15 minutes";

/**
 * Rows changed since the org's last sweep (with an overlap window; posting is
 * idempotent). If a source hits the per-tick limit the watermark only moves
 * up to the last row seen, so nothing is skipped.
 */
export async function sweepOrg(dataId: string): Promise<SyncResult> {
  const settings = await getLedgerSettings(dataId);
  if (!settings.enabled) return zero();
  const ctx: SyncContext = { settings, from: settings.start_date ?? "0000-01-01" };
  const st = await queryOne<{ since: string; now: string }>(
    `SELECT COALESCE(last_sweep_at - INTERVAL '${SWEEP_OVERLAP}', enabled_at - INTERVAL '${SWEEP_OVERLAP}', NOW() - INTERVAL '1 day')::text AS since, NOW()::text AS now FROM ledger_settings WHERE user_id = $1`,
    [dataId]
  );
  if (!st) return zero();
  const since = st.since;
  let watermark = st.now;
  let res = zero();
  type Src = { sql: string; run: (id: string) => Promise<SyncResult>; table: string };
  const sources: Src[] = [
    { table: "invoices", sql: `SELECT id, updated_at::text AS ts FROM invoices WHERE user_id = $1 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncInvoice(dataId, id, ctx) },
    { table: "invoice_payments", sql: `SELECT p.invoice_id AS id, GREATEST(p.created_at, COALESCE(p.refunded_at, p.created_at))::text AS ts FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.user_id = $1 AND (p.created_at >= $2::timestamptz OR p.refunded_at >= $2::timestamptz) ORDER BY 2 ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncInvoice(dataId, id, ctx) },
    { table: "credit_notes", sql: `SELECT id, updated_at::text AS ts FROM credit_notes WHERE user_id = $1 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncCreditNote(dataId, id, ctx) },
    { table: "expenses", sql: `SELECT id, created_at::text AS ts FROM expenses WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncExpense(dataId, id, ctx) },
    { table: "supplier_bills", sql: `SELECT id, updated_at::text AS ts FROM supplier_bills WHERE user_id = $1 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncBill(dataId, id, ctx) },
    { table: "stock_movements", sql: `SELECT id, created_at::text AS ts FROM stock_movements WHERE user_id = $1 AND created_at >= $2::timestamptz AND kind IN ('receive', 'consume', 'adjust') ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncStockMovement(dataId, id, ctx) },
    { table: "supplier_debit_notes", sql: `SELECT id, created_at::text AS ts FROM supplier_debit_notes WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncDebitNote(dataId, id, ctx) },
    { table: "gift_card_ledger", sql: `SELECT id, created_at::text AS ts FROM gift_card_ledger WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncGiftCardLedger(dataId, id, ctx) },
    { table: "gift_cards", sql: `SELECT id, updated_at::text AS ts FROM gift_cards WHERE user_id = $1 AND status IN ('expired', 'void') AND balance_minor > 0 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncGiftCardClosed(dataId, id, ctx) },
    { table: "pos_sales", sql: `SELECT id, updated_at::text AS ts FROM pos_sales WHERE user_id = $1 AND updated_at >= $2::timestamptz AND status IN ('completed', 'refunded', 'partially_refunded', 'voided') ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncPosSale(dataId, id, ctx) },
    { table: "pos_refunds", sql: `SELECT id, created_at::text AS ts FROM pos_refunds WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncPosRefund(dataId, id, ctx) },
    { table: "pos_cash_movements", sql: `SELECT id, created_at::text AS ts FROM pos_cash_movements WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncPosCashMovement(dataId, id, ctx) },
    { table: "pos_sessions", sql: `SELECT id, GREATEST(opened_at, COALESCE(closed_at, opened_at))::text AS ts FROM pos_sessions WHERE user_id = $1 AND (opened_at >= $2::timestamptz OR closed_at >= $2::timestamptz) ORDER BY GREATEST(opened_at, COALESCE(closed_at, opened_at)) ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncPosSession(dataId, id, ctx) },
    { table: "expense_claims", sql: `SELECT id, updated_at::text AS ts FROM expense_claims WHERE user_id = $1 AND updated_at >= $2::timestamptz AND status IN ('approved', 'paid') ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncExpenseClaim(dataId, id, ctx) },
    { table: "fund_donations", sql: `SELECT id, updated_at::text AS ts FROM fund_donations WHERE user_id = $1 AND updated_at >= $2::timestamptz AND status IN ('succeeded', 'refunded') ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncDonation(dataId, id, ctx) },
    { table: "deposit_movements", sql: `SELECT id, created_at::text AS ts FROM deposit_movements WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncDepositMovement(dataId, id, ctx) },
    { table: "sales_commission_statements", sql: `SELECT id, updated_at::text AS ts FROM sales_commission_statements WHERE user_id = $1 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncCommission(dataId, id, ctx) },
    { table: "prop_deposit_entries", sql: `SELECT id, updated_at::text AS ts FROM prop_deposit_entries WHERE user_id = $1 AND updated_at >= $2::timestamptz AND status = 'done' AND kind = 'refund' ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncPropertyDepositEntry(dataId, id, ctx) },
    { table: "prop_owner_statements", sql: `SELECT id, created_at::text AS ts FROM prop_owner_statements WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncOwnerStatement(dataId, id, ctx) },
    { table: "prop_payouts", sql: `SELECT id, created_at::text AS ts FROM prop_payouts WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncOwnerPayout(dataId, id, ctx) },
    { table: "asset_depreciation", sql: `SELECT id, created_at::text AS ts FROM asset_depreciation WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncDepreciation(dataId, id, ctx) },
    { table: "pay_runs", sql: `SELECT id, updated_at::text AS ts FROM pay_runs WHERE user_id = $1 AND status = 'approved' AND updated_at >= $2::timestamptz ORDER BY updated_at ASC, id ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncPayRun(dataId, id, ctx) },
  ];
  for (const s of sources) {
    if (!(await tableExists(s.table))) continue;
    const rows = await query<{ id: string; ts: string }>(s.sql, [dataId, since]).catch((err: unknown) => {
      console.error(`[ledger] sweep ${s.table} failed:`, err);
      return [] as Array<{ id: string; ts: string }>;
    });
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      res = add(res, await s.run(r.id));
    }
    if (rows.length >= SWEEP_LIMIT) {
      // The next sweep starts `overlap` before the watermark, so aim it exactly at the last row seen. Moving the
      // watermark to that row itself would re-read the same page forever once a page spans less than the overlap.
      const next = await queryOne<{ w: string }>(`SELECT LEAST($1::timestamptz + INTERVAL '${SWEEP_OVERLAP}', $2::timestamptz)::text AS w`, [rows[rows.length - 1].ts, watermark]);
      if (next) watermark = next.w;
    }
  }
  await query(`UPDATE ledger_settings SET last_sweep_at = $2::timestamptz WHERE user_id = $1`, [dataId, watermark]);
  return res;
}

/* ─── backfill ─────────────────────────────────────────────────────────── */

const PHASES = ["invoices", "credit_notes", "expenses", "supplier_bills", "stock_movements", "supplier_debit_notes", "gift_card_ledger", "gift_cards", "pos_sales", "pos_refunds", "pos_cash_movements", "pos_sessions", "expense_claims", "fund_donations", "deposit_movements", "asset_depreciation", "prop_deposit_entries", "prop_owner_statements", "prop_payouts", "pay_runs", "sales_commission_statements"] as const;
type Phase = (typeof PHASES)[number];

export interface BackfillResult extends SyncResult {
  done: boolean;
  /** Opaque resume token ("phase:last_id"); pass it back to continue. */
  cursor: string | null;
  phase: Phase | null;
  scanned: number;
}

function phaseSql(phase: Phase): { sql: string; run: (dataId: string, id: string, ctx: SyncContext) => Promise<SyncResult> } {
  switch (phase) {
    case "invoices": return { sql: `SELECT id FROM invoices WHERE user_id = $1 AND status <> 'draft' AND id > $3 AND (COALESCE(sent_at, created_at) >= $2::date OR EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = invoices.id AND (p.created_at >= $2::date OR p.refunded_at >= $2::date))) ORDER BY id ASC LIMIT $4`, run: syncInvoice };
    case "credit_notes": return { sql: `SELECT id FROM credit_notes WHERE user_id = $1 AND status <> 'draft' AND COALESCE(issued_at, created_at) >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncCreditNote };
    case "expenses": return { sql: `SELECT id FROM expenses WHERE user_id = $1 AND spent_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncExpense };
    case "supplier_bills": return { sql: `SELECT id FROM supplier_bills WHERE user_id = $1 AND status <> 'draft' AND id > $3 AND (COALESCE(issued_at, created_at) >= $2::date OR EXISTS (SELECT 1 FROM bill_payments p WHERE p.bill_id = supplier_bills.id AND p.paid_at >= $2::date)) ORDER BY id ASC LIMIT $4`, run: syncBill };
    case "stock_movements": return { sql: `SELECT id FROM stock_movements WHERE user_id = $1 AND kind IN ('receive', 'consume', 'adjust') AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncStockMovement };
    case "supplier_debit_notes": return { sql: `SELECT id FROM supplier_debit_notes WHERE user_id = $1 AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncDebitNote };
    case "gift_card_ledger": return { sql: `SELECT id FROM gift_card_ledger WHERE user_id = $1 AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncGiftCardLedger };
    case "gift_cards": return { sql: `SELECT id FROM gift_cards WHERE user_id = $1 AND status IN ('expired', 'void') AND balance_minor > 0 AND updated_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncGiftCardClosed };
    case "pos_sales": return { sql: `SELECT id FROM pos_sales WHERE user_id = $1 AND status IN ('completed', 'refunded', 'partially_refunded', 'voided') AND completed_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncPosSale };
    case "pos_refunds": return { sql: `SELECT id FROM pos_refunds WHERE user_id = $1 AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncPosRefund };
    case "pos_cash_movements": return { sql: `SELECT id FROM pos_cash_movements WHERE user_id = $1 AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncPosCashMovement };
    case "pos_sessions": return { sql: `SELECT id FROM pos_sessions WHERE user_id = $1 AND (opened_at >= $2::date OR closed_at >= $2::date) AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncPosSession };
    case "expense_claims": return { sql: `SELECT id FROM expense_claims WHERE user_id = $1 AND status IN ('approved', 'paid') AND (approved_at >= $2::date OR paid_at >= $2::date) AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncExpenseClaim };
    case "fund_donations": return { sql: `SELECT id FROM fund_donations WHERE user_id = $1 AND status IN ('succeeded', 'refunded') AND (COALESCE(received_at, created_at) >= $2::date OR refunded_at >= $2::date) AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncDonation };
    case "deposit_movements": return { sql: `SELECT id FROM deposit_movements WHERE user_id = $1 AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncDepositMovement };
    case "sales_commission_statements": return { sql: `SELECT id FROM sales_commission_statements WHERE user_id = $1 AND (approved_at >= $2::date OR paid_at >= $2::date) AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncCommission };
    case "prop_deposit_entries": return { sql: `SELECT id FROM prop_deposit_entries WHERE user_id = $1 AND status = 'done' AND kind = 'refund' AND updated_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncPropertyDepositEntry };
    case "prop_owner_statements": return { sql: `SELECT id FROM prop_owner_statements WHERE user_id = $1 AND period_key >= to_char($2::date, 'YYYY-MM') AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncOwnerStatement };
    case "prop_payouts": return { sql: `SELECT id FROM prop_payouts WHERE user_id = $1 AND paid_on >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncOwnerPayout };
    case "asset_depreciation": return { sql: `SELECT id FROM asset_depreciation WHERE user_id = $1 AND period_key >= to_char($2::date, 'YYYY-MM') AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncDepreciation };
    case "pay_runs": return { sql: `SELECT id FROM pay_runs WHERE user_id = $1 AND status = 'approved' AND period_to >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncPayRun };
  }
}

/**
 * Rebuild the books from source tables, oldest-first by phase, at most
 * `limit` source rows per call. Idempotent (already-posted sources are
 * skipped), so it is safe to re-run or resume after a failure. The books'
 * start date moves back to `from` so the tie-out knows history is included.
 */
export async function backfillLedger(dataId: string, opts: { from: string; cursor?: string | null; limit?: number }): Promise<BackfillResult> {
  const settings = await getLedgerSettings(dataId);
  if (!settings.enabled) throw new LedgerError(409, "bookkeeping_disabled", "Turn on bookkeeping first");
  if (!settings.start_date || opts.from < settings.start_date) {
    await query(`UPDATE ledger_settings SET start_date = $2, updated_at = NOW() WHERE user_id = $1`, [dataId, opts.from]);
  }
  const ctx: SyncContext = { settings: { ...settings, start_date: opts.from }, from: opts.from, silent: true };
  const budget = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const [phaseName, cursorAfter] = (opts.cursor ?? "").split(":");
  let after = cursorAfter ?? "";
  let idx = PHASES.indexOf(phaseName as Phase);
  if (idx < 0) { idx = 0; after = ""; }
  let res = zero();
  let scanned = 0;
  for (; idx < PHASES.length; idx++) {
    const phase = PHASES[idx];
    const def = phaseSql(phase);
    const table = phase === "gift_cards" ? "gift_cards" : phase;
    if (!(await tableExists(table))) { after = ""; continue; }
    const remaining = budget - scanned;
    if (remaining <= 0) return { ...res, done: false, cursor: `${phase}:${after}`, phase, scanned };
    const rows = await query<{ id: string }>(def.sql, [dataId, opts.from, after, remaining]);
    for (const r of rows) {
      res = add(res, await def.run(dataId, r.id, ctx));
      after = r.id;
      scanned += 1;
    }
    if (rows.length >= remaining) return { ...res, done: false, cursor: `${phase}:${after}`, phase, scanned };
    after = "";
  }
  return { ...res, done: true, cursor: null, phase: null, scanned };
}


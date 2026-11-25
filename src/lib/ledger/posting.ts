import { query, queryOne } from "@/lib/dsql";
import { parseItems } from "@/lib/money/items";
import { parseBreakdown } from "@/lib/money/tax";
import { parsePoLines } from "@/lib/procurement/purchase-orders";
import { tableExists } from "@/lib/table-exists";
import { accountKeyMap, getLedgerSettings } from "./accounts";
import { baseRate, findBySource, postRuleEntry, reverseEntry } from "./journal";
import {
  billEntry, billPaymentEntry, creditNoteEntry, expenseEntry, giftCardEntry, invoiceIssueEntry, payrollEntry, paymentEntry, refundEntry, stockEntry,
  type FxRates, type SalesLineKind,
} from "./rules";
import { LedgerError, toYmd, type LedgerSettings, type RuleEntry } from "./types";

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

/* ─── invoices: issue, payments, refunds, void ─────────────────────────── */

export async function syncInvoice(dataId: string, invoiceId: string, ctx: SyncContext): Promise<SyncResult> {
  const inv = await queryOne<{
    id: string; number: string; status: string; currency: string; contact_id: string | null; items: string | null; tax_breakdown: string | null;
    subtotal_minor: string; tax_minor: string; total_minor: string; sent_at: string | Date | null; created_at: string | Date;
  }>(
    `SELECT id, number, status, currency, contact_id, items, tax_breakdown, subtotal_minor, tax_minor, total_minor, sent_at, created_at FROM invoices WHERE user_id = $1 AND id = $2`,
    [dataId, invoiceId]
  );
  if (!inv || inv.status === "draft") return zero();
  let res = zero();
  const issue = await findBySource(dataId, "invoice", inv.id, "issue");
  if (inv.status === "void") {
    if (issue && issue.status === "posted") {
      await reverseEntry(dataId, issue.id, { entry_date: toYmd(new Date()), memo: `Invoice ${inv.number} voided`, onClosed: "next_open", silent: ctx.silent, ignoreBankMatch: true });
      res.posted += 1;
    }
    return res;
  }
  const items = parseItems(inv.items);
  const giftIds = new Set<string>();
  const productIds = items.map((i) => i.product_id).filter((x): x is string => Boolean(x));
  if (productIds.length > 0) {
    const rows = await query<{ id: string }>(`SELECT id FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND is_gift_card = TRUE`, [dataId, productIds]).catch(() => []);
    for (const r of rows) giftIds.add(r.id);
  }
  const kindOf = (it: (typeof items)[number], amount: number): SalesLineKind => {
    if (it.product_id && giftIds.has(it.product_id)) return "gift_card";
    if (amount < 0) return /loyalty|points/i.test(it.description) ? "loyalty" : "discount";
    return "revenue";
  };
  res = add(res, await post(dataId, invoiceIssueEntry({
    id: inv.id, number: inv.number, date: toYmd(inv.sent_at ?? inv.created_at), currency: inv.currency, contact_id: inv.contact_id,
    subtotal_minor: Number(inv.subtotal_minor), tax_minor: Number(inv.tax_minor), total_minor: Number(inv.total_minor),
    lines: items.map((it) => {
      const amount = Math.round(it.qty * it.unit_minor);
      return { description: it.description, amount_minor: amount, kind: kindOf(it, amount) };
    }),
    breakdown: parseBreakdown(inv.tax_breakdown).map((b) => ({ rate_id: b.rate_id, name: b.name, tax_minor: b.tax_minor })),
  }), ctx));

  const booked = await findBySource(dataId, "invoice", inv.id, "issue");
  const pays = await query<{ id: string; provider: string; amount_minor: string; currency: string; created_at: string | Date; refunded_minor: string | null; refunded_at: string | Date | null }>(
    `SELECT id, provider, amount_minor, currency, created_at, refunded_minor, refunded_at FROM invoice_payments WHERE invoice_id = $1 AND status = 'succeeded' ORDER BY created_at ASC LIMIT 500`,
    [inv.id]
  );
  if (pays.length === 0) return res;
  const map = await accountKeyMap(dataId);
  const arId = map.get("ar");
  for (const p of pays) {
    const { fx, rate } = await settlementFx(dataId, ctx, p.currency, booked);
    res = add(res, await post(dataId, paymentEntry({ id: p.id, invoice_number: inv.number, date: toYmd(p.created_at), currency: p.currency, amount_minor: Number(p.amount_minor), provider: p.provider, contact_id: inv.contact_id, fx }), ctx, rate));
    const cumulative = Number(p.refunded_minor ?? 0);
    if (cumulative <= 0 || !arId) continue;
    const done = await queryOne<{ s: string | null }>(
      `SELECT SUM(l.debit_minor) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
        WHERE e.user_id = $1 AND e.source_kind = 'refund' AND e.source_id = $2 AND l.account_id = $3`,
      [dataId, p.id, arId]
    );
    const already = Number(done?.s ?? 0);
    if (cumulative > already) {
      res = add(res, await post(dataId, refundEntry({
        id: p.id, invoice_number: inv.number, date: toYmd(p.refunded_at ?? new Date()), currency: p.currency, amount_minor: cumulative - already,
        provider: p.provider, contact_id: inv.contact_id, fx, cumulative_minor: cumulative,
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

export async function syncExpense(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const e = await queryOne<{ id: string; category: string; vendor: string | null; description: string | null; amount_minor: string; tax_minor: string; currency: string; spent_at: string | Date; ref_kind: string | null }>(
    `SELECT id, category, vendor, description, amount_minor, tax_minor, currency, spent_at, ref_kind FROM expenses WHERE user_id = $1 AND id = $2`,
    [dataId, id]
  );
  // Bill payments also write an expense row (category purchases, ref_kind bill) for job costing: the bill payment posts the cash, not the expense.
  if (!e || e.ref_kind === "bill") return zero();
  return post(dataId, expenseEntry({ id: e.id, date: toYmd(e.spent_at), currency: e.currency, category: e.category, amount_minor: Number(e.amount_minor), tax_minor: Number(e.tax_minor), vendor: e.vendor, description: e.description }), ctx);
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
  const issue = await findBySource(dataId, "bill", b.id, "issue");
  if (b.status === "void") {
    if (issue && issue.status === "posted") {
      await reverseEntry(dataId, issue.id, { entry_date: toYmd(new Date()), memo: `Bill ${b.number} voided`, onClosed: "next_open", silent: ctx.silent, ignoreBankMatch: true });
      res.posted += 1;
    }
    return res;
  }
  const lines = parsePoLines(b.items);
  const stocked = new Set<string>();
  const pids = lines.map((l) => l.product_id).filter((x): x is string => Boolean(x));
  if (b.purchase_order_id && pids.length > 0) {
    const rows = await query<{ id: string }>(`SELECT id FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND track_stock = TRUE`, [dataId, pids]).catch(() => []);
    for (const r of rows) stocked.add(r.id);
  }
  res = add(res, await post(dataId, billEntry({
    id: b.id, number: b.number, date: toYmd(b.issued_at ?? b.created_at), currency: b.currency, supplier: b.supplier_name,
    subtotal_minor: Number(b.subtotal_minor), tax_minor: Number(b.tax_minor), total_minor: Number(b.total_minor),
    lines: lines.map((l) => ({ description: l.description, amount_minor: Math.round(l.qty * l.unit_minor), stocked: Boolean(l.product_id && stocked.has(l.product_id)) })),
  }), ctx));
  const booked = await findBySource(dataId, "bill", b.id, "issue");
  const pays = await query<{ id: string; amount_minor: string; currency: string; paid_at: string | Date }>(
    `SELECT id, amount_minor, currency, paid_at FROM bill_payments WHERE user_id = $1 AND bill_id = $2 ORDER BY paid_at ASC LIMIT 500`,
    [dataId, b.id]
  );
  for (const p of pays) {
    const { fx, rate } = await settlementFx(dataId, ctx, p.currency, booked);
    res = add(res, await post(dataId, billPaymentEntry({ id: p.id, bill_number: b.number, date: toYmd(p.paid_at), currency: p.currency, amount_minor: Number(p.amount_minor), fx }), ctx, rate));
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
  const m = await queryOne<{ id: string; product_id: string; kind: string; qty: number; ref_kind: string | null; ref_id: string | null; created_at: string | Date; cost_minor: string | null; currency: string | null; name: string | null; track_stock: boolean | null }>(
    `SELECT m.id, m.product_id, m.kind, m.qty, m.ref_kind, m.ref_id, m.created_at, p.cost_minor, p.currency, p.name, p.track_stock
       FROM stock_movements m LEFT JOIN products p ON p.id = m.product_id AND p.user_id = m.user_id WHERE m.user_id = $1 AND m.id = $2`,
    [dataId, id]
  );
  if (!m || !["receive", "consume", "adjust"].includes(m.kind)) return zero();
  let unit = Number(m.cost_minor ?? 0);
  if (m.kind === "receive" && m.ref_kind === "purchase_order" && m.ref_id) {
    const po = await queryOne<{ items: string | null }>(`SELECT items FROM purchase_orders WHERE user_id = $1 AND id = $2`, [dataId, m.ref_id]).catch(() => null);
    const line = parsePoLines(po?.items).find((l) => l.product_id === m.product_id);
    if (line) unit = line.unit_minor;
  }
  return post(dataId, stockEntry({ id: m.id, kind: m.kind, qty: Number(m.qty), unit_cost_minor: unit, currency: m.currency ?? ctx.settings.base_currency, date: toYmd(m.created_at), ref_kind: m.ref_kind, product_name: m.name }), ctx);
}

/* ─── gift cards ───────────────────────────────────────────────────────── */

export async function syncGiftCardLedger(dataId: string, id: string, ctx: SyncContext): Promise<SyncResult> {
  const g = await queryOne<{ id: string; kind: string; amount_minor: string; created_at: string | Date; currency: string | null; issued_via: string | null }>(
    `SELECT g.id, g.kind, g.amount_minor, g.created_at, c.currency, c.issued_via FROM gift_card_ledger g LEFT JOIN gift_cards c ON c.id = g.gift_card_id AND c.user_id = g.user_id
      WHERE g.user_id = $1 AND g.id = $2`,
    [dataId, id]
  );
  if (!g) return zero();
  return post(dataId, giftCardEntry({ id: g.id, kind: g.kind, amount_minor: Number(g.amount_minor), currency: g.currency ?? ctx.settings.base_currency, date: toYmd(g.created_at), sold: g.issued_via === "storefront" }), ctx);
}

/** Expiry flips the card status without a ledger row: release the remaining balance as breakage once. */
export async function syncGiftCardExpiry(dataId: string, cardId: string, ctx: SyncContext): Promise<SyncResult> {
  const c = await queryOne<{ id: string; status: string; balance_minor: string; currency: string; updated_at: string | Date }>(`SELECT id, status, balance_minor, currency, updated_at FROM gift_cards WHERE user_id = $1 AND id = $2`, [dataId, cardId]);
  if (!c || c.status !== "expired" || Number(c.balance_minor) <= 0) return zero();
  const rule = giftCardEntry({ id: c.id, kind: "expire", amount_minor: -Number(c.balance_minor), currency: c.currency, date: toYmd(c.updated_at), sold: false });
  if (rule) rule.source_event_id = "expire";
  return post(dataId, rule, ctx);
}

/* ─── payroll ──────────────────────────────────────────────────────────── */

/** Accrue gross pay from the payroll export for a date range (one entry per currency; idempotent per range). */
export async function postPayroll(dataId: string, range: { from: string; to: string }): Promise<SyncResult> {
  const settings = await getLedgerSettings(dataId);
  if (!settings.enabled) throw new LedgerError(409, "bookkeeping_disabled", "Turn on bookkeeping first");
  const { payrollExport } = await import("@/lib/workforce/payroll");
  const exp = await payrollExport(dataId, range);
  let res = zero();
  const ctx: SyncContext = { settings, from: "0000-01-01" };
  for (const [currency, gross] of Object.entries(exp.totals.gross_by_currency)) {
    res = add(res, await post(dataId, payrollEntry({ from: range.from, to: range.to, currency, gross_minor: gross }), ctx));
  }
  return res;
}

/* ─── event consumer ───────────────────────────────────────────────────── */

const ENTITY_EVENTS = new Set([
  "invoice.sent", "invoice.paid", "invoice.overdue", "payment.refunded", "credit_note.issued", "expense.created",
  "supplier_bill.created", "supplier_bill.paid", "purchase_order.received", "product.stock_changed", "gift_card.issued",
  "order.paid", "order.cancelled", "return.refunded",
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
      return o?.invoice_id ? syncInvoice(d, o.invoice_id, ctx) : zero();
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
    { table: "invoices", sql: `SELECT id, updated_at::text AS ts FROM invoices WHERE user_id = $1 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncInvoice(dataId, id, ctx) },
    { table: "invoice_payments", sql: `SELECT p.invoice_id AS id, GREATEST(p.created_at, COALESCE(p.refunded_at, p.created_at))::text AS ts FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.user_id = $1 AND (p.created_at >= $2::timestamptz OR p.refunded_at >= $2::timestamptz) ORDER BY 2 ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncInvoice(dataId, id, ctx) },
    { table: "credit_notes", sql: `SELECT id, updated_at::text AS ts FROM credit_notes WHERE user_id = $1 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncCreditNote(dataId, id, ctx) },
    { table: "expenses", sql: `SELECT id, created_at::text AS ts FROM expenses WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncExpense(dataId, id, ctx) },
    { table: "supplier_bills", sql: `SELECT id, updated_at::text AS ts FROM supplier_bills WHERE user_id = $1 AND updated_at >= $2::timestamptz ORDER BY updated_at ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncBill(dataId, id, ctx) },
    { table: "stock_movements", sql: `SELECT id, created_at::text AS ts FROM stock_movements WHERE user_id = $1 AND created_at >= $2::timestamptz AND kind IN ('receive', 'consume', 'adjust') ORDER BY created_at ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncStockMovement(dataId, id, ctx) },
    { table: "gift_card_ledger", sql: `SELECT id, created_at::text AS ts FROM gift_card_ledger WHERE user_id = $1 AND created_at >= $2::timestamptz ORDER BY created_at ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncGiftCardLedger(dataId, id, ctx) },
    { table: "gift_cards", sql: `SELECT id, updated_at::text AS ts FROM gift_cards WHERE user_id = $1 AND status = 'expired' AND updated_at >= $2::timestamptz ORDER BY updated_at ASC LIMIT ${SWEEP_LIMIT}`, run: (id) => syncGiftCardExpiry(dataId, id, ctx) },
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
      const lastTs = rows[rows.length - 1].ts;
      const earlier = await queryOne<{ lt: boolean }>(`SELECT $1::timestamptz < $2::timestamptz AS lt`, [lastTs, watermark]);
      if (earlier?.lt) watermark = lastTs;
    }
  }
  await query(`UPDATE ledger_settings SET last_sweep_at = $2::timestamptz WHERE user_id = $1`, [dataId, watermark]);
  return res;
}

/* ─── backfill ─────────────────────────────────────────────────────────── */

const PHASES = ["invoices", "credit_notes", "expenses", "supplier_bills", "stock_movements", "gift_card_ledger", "gift_cards"] as const;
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
    case "invoices": return { sql: `SELECT id FROM invoices WHERE user_id = $1 AND status <> 'draft' AND COALESCE(sent_at, created_at) >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncInvoice };
    case "credit_notes": return { sql: `SELECT id FROM credit_notes WHERE user_id = $1 AND status <> 'draft' AND COALESCE(issued_at, created_at) >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncCreditNote };
    case "expenses": return { sql: `SELECT id FROM expenses WHERE user_id = $1 AND spent_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncExpense };
    case "supplier_bills": return { sql: `SELECT id FROM supplier_bills WHERE user_id = $1 AND status <> 'draft' AND COALESCE(issued_at, created_at) >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncBill };
    case "stock_movements": return { sql: `SELECT id FROM stock_movements WHERE user_id = $1 AND kind IN ('receive', 'consume', 'adjust') AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncStockMovement };
    case "gift_card_ledger": return { sql: `SELECT id FROM gift_card_ledger WHERE user_id = $1 AND created_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncGiftCardLedger };
    case "gift_cards": return { sql: `SELECT id FROM gift_cards WHERE user_id = $1 AND status = 'expired' AND updated_at >= $2::date AND id > $3 ORDER BY id ASC LIMIT $4`, run: syncGiftCardExpiry };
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


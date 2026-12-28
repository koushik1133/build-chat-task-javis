import { randomUUID } from "crypto";
import { z } from "zod";
import { getBranding } from "@/lib/branding";
import { query, queryOne } from "@/lib/dsql";
import { toCsv } from "@/lib/export/csv";
import { businessName } from "@/lib/money/quotes";
import { renderTablePdf } from "@/lib/pdf/report-document";
import { safeFileName } from "@/lib/reports/export";
import { parseItems } from "@/lib/money/items";
import { tableExists } from "@/lib/table-exists";
import { getLedgerSettings } from "./accounts";
import {
  balanceSheet, cashFlow, periodKeysBetween, previousRange, profitAndLoss, tieOutRows, trialBalance, withRunningBalance,
  type BalanceRow, type BalanceSheet, type CashFlow, type CashLine, type GlLine, type ProfitAndLoss, type TieOutRow, type TrialBalance,
} from "./pure";
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, LedgerError, isPeriodKey, isYmd, toYmd, type AccountSubtype, type AccountType } from "./types";
import { minorToText } from "@/lib/money/minor";

/**
 * Financial statements. SQL does the grouping (posted + reversed entries, a
 * reversal pair nets to zero); the statement maths is pure (./pure).
 * Every figure is in the books' base currency unless stated otherwise.
 */

const POSTED = `e.status IN ('posted', 'reversed')`;
const asType = (v: string): AccountType => ((ACCOUNT_TYPES as readonly string[]).includes(v) ? (v as AccountType) : "asset");
const asSubtype = (v: string): AccountSubtype => ((ACCOUNT_SUBTYPES as readonly string[]).includes(v) ? (v as AccountSubtype) : "other");

/** Per-account base debit/credit totals for entries dated within [from, to] (either bound optional). */
export async function balanceRows(dataId: string, range: { from?: string | null; to?: string | null } = {}): Promise<BalanceRow[]> {
  const rows = await query<{ account_id: string; code: string | null; name: string | null; type: string | null; subtype: string | null; debit: string; credit: string }>(
    `SELECT l.account_id, a.code, a.name, a.type, a.subtype, SUM(l.base_debit_minor) AS debit, SUM(l.base_credit_minor) AS credit
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
       LEFT JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
      WHERE l.user_id = $1 AND ${POSTED}
        AND ($2::date IS NULL OR e.entry_date >= $2::date) AND ($3::date IS NULL OR e.entry_date <= $3::date)
      GROUP BY l.account_id, a.code, a.name, a.type, a.subtype`,
    [dataId, range.from ?? null, range.to ?? null]
  );
  return rows.map((r) => ({
    account_id: r.account_id, code: r.code ?? "?", name: r.name ?? "Unknown account", type: asType(r.type ?? "asset"), subtype: asSubtype(r.subtype ?? "other"),
    debit_minor: Number(r.debit), credit_minor: Number(r.credit),
  }));
}

function need(v: string | null | undefined, name: string): string {
  if (!isYmd(v)) throw new LedgerError(400, "invalid_date", `${name} must be YYYY-MM-DD`);
  return v;
}

export interface ReportMeta { currency: string; generated_at: string }

export async function getTrialBalance(dataId: string, asOf: string): Promise<TrialBalance & ReportMeta & { as_of: string }> {
  need(asOf, "as_of");
  const [settings, rows] = await Promise.all([getLedgerSettings(dataId), balanceRows(dataId, { to: asOf })]);
  return { ...trialBalance(rows), as_of: asOf, currency: settings.base_currency, generated_at: new Date().toISOString() };
}

export async function getProfitAndLoss(dataId: string, from: string, to: string): Promise<ProfitAndLoss & ReportMeta & { from: string; to: string; previous_range: { from: string; to: string } }> {
  need(from, "from");
  need(to, "to");
  if (to < from) throw new LedgerError(400, "invalid_range", "to must not be before from");
  const prev = previousRange(from, to);
  const [settings, current, previous, budget] = await Promise.all([
    getLedgerSettings(dataId), balanceRows(dataId, { from, to }), balanceRows(dataId, prev), budgetByAccount(dataId, periodKeysBetween(from, to)),
  ]);
  // Accounts with a budget but no activity still need a row: add zero rows for them.
  const known = new Set(current.map((r) => r.account_id));
  const missing = [...budget.keys()].filter((id) => !known.has(id));
  if (missing.length > 0) {
    const accs = await query<{ id: string; code: string; name: string; type: string; subtype: string }>(`SELECT id, code, name, type, subtype FROM ledger_accounts WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, missing]);
    for (const a of accs) current.push({ account_id: a.id, code: a.code, name: a.name, type: asType(a.type), subtype: asSubtype(a.subtype), debit_minor: 0, credit_minor: 0 });
  }
  return { ...profitAndLoss(current, previous, budget), from, to, previous_range: prev, currency: settings.base_currency, generated_at: new Date().toISOString() };
}

export async function getBalanceSheet(dataId: string, asOf: string): Promise<BalanceSheet & ReportMeta & { as_of: string }> {
  need(asOf, "as_of");
  const [settings, rows] = await Promise.all([getLedgerSettings(dataId), balanceRows(dataId, { to: asOf })]);
  return { ...balanceSheet(rows), as_of: asOf, currency: settings.base_currency, generated_at: new Date().toISOString() };
}

export async function getCashFlow(dataId: string, from: string, to: string): Promise<CashFlow & ReportMeta & { from: string; to: string }> {
  need(from, "from");
  need(to, "to");
  if (to < from) throw new LedgerError(400, "invalid_range", "to must not be before from");
  const [settings, opening, lines] = await Promise.all([
    getLedgerSettings(dataId),
    queryOne<{ bal: string | null }>(
      `SELECT SUM(l.base_debit_minor - l.base_credit_minor) AS bal FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
         JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
        WHERE l.user_id = $1 AND ${POSTED} AND a.subtype = 'bank' AND e.entry_date < $2::date`,
      [dataId, from]
    ),
    query<{ entry_id: string; type: string; subtype: string; d: string; c: string }>(
      `SELECT l.entry_id, a.type, a.subtype, l.base_debit_minor AS d, l.base_credit_minor AS c FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
         JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
        WHERE l.user_id = $1 AND ${POSTED} AND e.entry_date >= $2::date AND e.entry_date <= $3::date
          AND l.entry_id IN (SELECT x.entry_id FROM journal_lines x JOIN ledger_accounts b ON b.id = x.account_id AND b.user_id = x.user_id WHERE x.user_id = $1 AND b.subtype = 'bank')
        LIMIT 200000`,
      [dataId, from, to]
    ),
  ]);
  const cashLines: CashLine[] = lines.map((l) => ({ entry_id: l.entry_id, type: asType(l.type), subtype: asSubtype(l.subtype), base_debit_minor: Number(l.d), base_credit_minor: Number(l.c) }));
  return { ...cashFlow(cashLines, Number(opening?.bal ?? 0)), from, to, currency: settings.base_currency, generated_at: new Date().toISOString() };
}

export interface GeneralLedger extends ReportMeta {
  account: { id: string; code: string; name: string; type: AccountType };
  from: string;
  to: string;
  opening_minor: number;
  closing_minor: number;
  lines: Array<GlLine & { balance_minor: number; source_kind: string }>;
  truncated: boolean;
}

export async function getGeneralLedger(dataId: string, accountId: string, from: string, to: string, limit = 2000): Promise<GeneralLedger> {
  need(from, "from");
  need(to, "to");
  const acc = await queryOne<{ id: string; code: string; name: string; type: string }>(`SELECT id, code, name, type FROM ledger_accounts WHERE user_id = $1 AND (id = $2 OR code = $2) LIMIT 1`, [dataId, accountId]);
  if (!acc) throw new Error("Account not found");
  const cap = Math.min(Math.max(limit, 1), 5000);
  const [settings, opening, rows] = await Promise.all([
    getLedgerSettings(dataId),
    queryOne<{ bal: string | null }>(
      `SELECT SUM(l.base_debit_minor - l.base_credit_minor) AS bal FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
        WHERE l.user_id = $1 AND l.account_id = $2 AND ${POSTED} AND e.entry_date < $3::date`,
      [dataId, acc.id, from]
    ),
    query<{ entry_id: string; number: number; entry_date: string | Date; memo: string | null; line_memo: string | null; source_kind: string; d: string; c: string }>(
      `SELECT l.entry_id, e.number, e.entry_date, e.memo, l.memo AS line_memo, e.source_kind, l.base_debit_minor AS d, l.base_credit_minor AS c
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
        WHERE l.user_id = $1 AND l.account_id = $2 AND ${POSTED} AND e.entry_date >= $3::date AND e.entry_date <= $4::date
        ORDER BY e.entry_date ASC, e.number ASC, l.line_no ASC LIMIT $5`,
      [dataId, acc.id, from, to, cap + 1]
    ),
  ]);
  const truncated = rows.length > cap;
  const openingMinor = Number(opening?.bal ?? 0);
  const lines = withRunningBalance(
    openingMinor,
    rows.slice(0, cap).map((r) => ({ entry_id: r.entry_id, number: Number(r.number), entry_date: toYmd(r.entry_date), memo: r.line_memo ?? r.memo, debit_minor: Number(r.d), credit_minor: Number(r.c), source_kind: r.source_kind }))
  );
  return {
    account: { id: acc.id, code: acc.code, name: acc.name, type: asType(acc.type) }, from, to, opening_minor: openingMinor,
    closing_minor: lines.length ? lines[lines.length - 1].balance_minor : openingMinor, lines, truncated,
    currency: settings.base_currency, generated_at: new Date().toISOString(),
  };
}

/* ─── tie-outs ─────────────────────────────────────────────────────────── */

export interface TieOut extends ReportMeta {
  rows: TieOutRow[];
  ok: boolean;
  /** Tax check window. */
  from: string;
  to: string;
  notes: string[];
}

/** Ledger balance of every account with `subtype`, per transaction currency (document currency, not base). */
async function ledgerBySubtype(dataId: string, subtype: AccountSubtype, sign: 1 | -1, range?: { from: string; to: string }): Promise<Map<string, number>> {
  const rows = await query<{ currency: string; bal: string }>(
    `SELECT l.currency, SUM(l.debit_minor - l.credit_minor) AS bal FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id AND e.user_id = l.user_id
       JOIN ledger_accounts a ON a.id = l.account_id AND a.user_id = l.user_id
      WHERE l.user_id = $1 AND ${POSTED} AND a.subtype = $2
        AND ($3::date IS NULL OR e.entry_date >= $3::date) AND ($4::date IS NULL OR e.entry_date <= $4::date)
      GROUP BY l.currency`,
    [dataId, subtype, range?.from ?? null, range?.to ?? null]
  );
  return new Map(rows.map((r) => [r.currency, sign * Number(r.bal)]));
}

function addTo(map: Map<string, number>, currency: string, amount: number): void {
  map.set(currency, (map.get(currency) ?? 0) + amount);
}

/**
 * Sub-ledger tie-outs, per document currency:
 *   receivables  ledger A/R  vs  open invoices (total − net paid; voided ones only what was paid) − issued credit notes
 *   payables     ledger A/P  vs  open supplier bills (total − paid)
 *   tax          tax payable credited in the window  vs  tax on the invoices and credit notes the
 *                tax compliance reports select for the same window (issued, non-void, by issue date) plus till sales net of till refunds
 * Documents dated before the books' start date are only in the sub-ledger; the notes say so.
 */
export async function getTieOut(dataId: string, range: { from: string; to: string }): Promise<TieOut> {
  need(range.from, "from");
  need(range.to, "to");
  const settings = await getLedgerSettings(dataId);
  const start = settings.start_date;
  const notes: string[] = [];
  const [arLedger, apLedger, taxLedger] = await Promise.all([
    ledgerBySubtype(dataId, "receivable", 1), ledgerBySubtype(dataId, "payable", -1), ledgerBySubtype(dataId, "tax_payable", -1, range),
  ]);

  const arSub = new Map<string, number>();
  const taxSub = new Map<string, number>();
  const inv = await query<{ currency: string; open: string }>(
    `SELECT currency, SUM((CASE WHEN status = 'void' THEN 0 ELSE total_minor END) - COALESCE(paid_minor, 0)) AS open FROM invoices WHERE user_id = $1 AND status <> 'draft' GROUP BY currency`,
    [dataId]
  );
  for (const r of inv) addTo(arSub, r.currency, Number(r.open));
  const invTax = await query<{ currency: string; tax: string }>(
    `SELECT currency, SUM(tax_minor) AS tax FROM invoices WHERE user_id = $1 AND status NOT IN ('draft', 'void')
        AND COALESCE(sent_at, created_at) >= $2::date AND COALESCE(sent_at, created_at) < ($3::date + 1) GROUP BY currency`,
    [dataId, range.from, range.to]
  );
  for (const r of invTax) addTo(taxSub, r.currency, Number(r.tax));
  // Levies collected for an authority (guest levies) are owed like tax, but are lines of their own on the invoice.
  const levies = await query<{ currency: string; items: string | null }>(
    `SELECT currency, items FROM invoices WHERE user_id = $1 AND status NOT IN ('draft', 'void') AND items LIKE '%"ledger":"levy"%' AND COALESCE(sent_at, created_at) >= $2::date AND COALESCE(sent_at, created_at) < ($3::date + 1) LIMIT 5000`,
    [dataId, range.from, range.to]
  );
  for (const r of levies) for (const it of parseItems(r.items)) if (it.ledger === "levy") addTo(taxSub, r.currency, Math.round(it.qty * it.unit_minor));
  if (await tableExists("credit_notes")) {
    const cn = await query<{ currency: string; total: string }>(`SELECT currency, SUM(total_minor) AS total FROM credit_notes WHERE user_id = $1 AND status <> 'draft' GROUP BY currency`, [dataId]);
    for (const r of cn) addTo(arSub, r.currency, -Number(r.total));
    const cnTax = await query<{ currency: string; tax: string }>(
      `SELECT currency, SUM(tax_minor) AS tax FROM credit_notes WHERE user_id = $1 AND status <> 'draft'
          AND COALESCE(issued_at, created_at) >= $2::date AND COALESCE(issued_at, created_at) < ($3::date + 1) GROUP BY currency`,
      [dataId, range.from, range.to]
    );
    for (const r of cnTax) addTo(taxSub, r.currency, -Number(r.tax));
  }
  if (await tableExists("pos_sales")) {
    // Till sales have no invoice: their tax is owed all the same.
    const pos = await query<{ currency: string; tax: string }>(
      `SELECT currency, SUM(tax_minor) AS tax FROM pos_sales WHERE user_id = $1 AND status IN ('completed', 'refunded', 'partially_refunded') AND completed_at >= $2::date AND completed_at < ($3::date + 1) GROUP BY currency`,
      [dataId, range.from, range.to]
    );
    for (const r of pos) addTo(taxSub, r.currency, Number(r.tax));
    const back = await query<{ currency: string; tax: string }>(
      `SELECT s.currency, SUM(r.tax_minor) AS tax FROM pos_refunds r JOIN pos_sales s ON s.id = r.sale_id AND s.user_id = r.user_id WHERE r.user_id = $1 AND r.created_at >= $2::date AND r.created_at < ($3::date + 1) GROUP BY s.currency`,
      [dataId, range.from, range.to]
    );
    for (const r of back) addTo(taxSub, r.currency, -Number(r.tax));
  }
  const apSub = new Map<string, number>();
  if (await tableExists("supplier_bills")) {
    const bills = await query<{ currency: string; open: string }>(
      `SELECT currency, SUM(total_minor - COALESCE(paid_minor, 0) - COALESCE(credited_minor, 0)) AS open FROM supplier_bills WHERE user_id = $1 AND status NOT IN ('draft', 'void') GROUP BY currency`,
      [dataId]
    );
    for (const r of bills) addTo(apSub, r.currency, Number(r.open));
  }
  if (await tableExists("supplier_debit_notes")) {
    // Credit from goods sent back that no bill has absorbed yet (the bill is paid, or not raised): the ledger holds it as a debit on payables.
    const held = await query<{ currency: string; held: string }>(
      `SELECT currency, SUM(total_minor - COALESCE(applied_minor, 0)) AS held FROM supplier_debit_notes WHERE user_id = $1 AND status <> 'void' GROUP BY currency`,
      [dataId]
    );
    for (const r of held) addTo(apSub, r.currency, -Number(r.held));
  }

  const rows = [...tieOutRows("receivables", arLedger, arSub), ...tieOutRows("payables", apLedger, apSub), ...tieOutRows("tax", taxLedger, taxSub)];
  const ok = rows.every((r) => r.ok);
  if (!ok) {
    if (start) notes.push(`Documents dated before ${start} are not in the ledger. Run the backfill from an earlier date to bring them in.`);
    notes.push("Automatic postings run on the scheduler tick; documents changed in the last few minutes may not be posted yet.");
    if (rows.some((r) => r.check === "tax" && !r.ok)) notes.push("Tax collected on bank-line categorisations and manual journals is in the ledger but not on an invoice, and postings moved out of a closed period land in the next open one.");
  }
  return { rows, ok, from: range.from, to: range.to, notes, currency: settings.base_currency, generated_at: new Date().toISOString() };
}

/* ─── budgets ──────────────────────────────────────────────────────────── */

export interface BudgetRow { id: string; account_id: string; period_key: string; amount_minor: number }

export async function listBudgets(dataId: string, periodKeys: readonly string[]): Promise<BudgetRow[]> {
  if (periodKeys.length === 0) return [];
  const rows = await query<{ id: string; account_id: string; period_key: string; amount_minor: string }>(
    `SELECT id, account_id, period_key, amount_minor FROM budgets WHERE user_id = $1 AND period_key = ANY($2::text[]) ORDER BY period_key, account_id LIMIT 5000`,
    [dataId, [...periodKeys]]
  );
  return rows.map((r) => ({ ...r, amount_minor: Number(r.amount_minor) }));
}

async function budgetByAccount(dataId: string, periodKeys: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const b of await listBudgets(dataId, periodKeys)) out.set(b.account_id, (out.get(b.account_id) ?? 0) + b.amount_minor);
  return out;
}

export const BudgetInputSchema = z
  .object({
    account_id: z.string().min(1).max(100),
    period_key: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    /** Presentation sign: positive for both a revenue target and a cost allowance. 0 clears the budget. */
    amount_minor: z.number().int().min(0).max(1_000_000_000_000),
  })
  .strict();

export async function upsertBudget(dataId: string, input: z.infer<typeof BudgetInputSchema>): Promise<BudgetRow | null> {
  if (!isPeriodKey(input.period_key)) throw new LedgerError(400, "invalid_period", "period_key must be YYYY-MM");
  const acc = await queryOne<{ id: string; type: string }>(`SELECT id, type FROM ledger_accounts WHERE user_id = $1 AND id = $2`, [dataId, input.account_id]);
  if (!acc) throw new Error("Account not found");
  if (acc.type !== "income" && acc.type !== "expense") throw new LedgerError(400, "invalid_account", "Budgets apply to income and expense accounts");
  if (input.amount_minor === 0) {
    await query(`DELETE FROM budgets WHERE user_id = $1 AND account_id = $2 AND period_key = $3`, [dataId, input.account_id, input.period_key]);
    return null;
  }
  const rows = await query<{ id: string }>(
    `INSERT INTO budgets (id, user_id, account_id, period_key, amount_minor) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, account_id, period_key) DO UPDATE SET amount_minor = $5, updated_at = NOW() RETURNING id`,
    [randomUUID(), dataId, input.account_id, input.period_key, input.amount_minor]
  );
  return { id: rows[0].id, account_id: input.account_id, period_key: input.period_key, amount_minor: input.amount_minor };
}

/* ─── export (CSV + PDF) ───────────────────────────────────────────────── */

export interface ReportTable {
  title: string;
  subtitle: string;
  columns: Array<{ key: string; label: string; align?: "left" | "right" }>;
  rows: Array<Record<string, string>>;
  totals?: Record<string, string> | null;
}

/** Plain decimal (no symbol, no grouping) so the CSV opens as numbers in a spreadsheet. */
export function decimal(minor: number, currency: string): string {
  return minorToText(minor, currency);
}

export function trialBalanceTable(r: Awaited<ReturnType<typeof getTrialBalance>>): ReportTable {
  return {
    title: "Trial balance", subtitle: `As of ${r.as_of} · ${r.currency}`,
    columns: [{ key: "code", label: "Code" }, { key: "name", label: "Account" }, { key: "debit", label: "Debit", align: "right" }, { key: "credit", label: "Credit", align: "right" }],
    rows: r.rows.map((x) => ({ code: x.code, name: x.name, debit: x.balance_debit ? decimal(x.balance_debit, r.currency) : "", credit: x.balance_credit ? decimal(x.balance_credit, r.currency) : "" })),
    totals: { code: "", name: "Total", debit: decimal(r.total_debit, r.currency), credit: decimal(r.total_credit, r.currency) },
  };
}

export function pnlTable(r: Awaited<ReturnType<typeof getProfitAndLoss>>): ReportTable {
  const rows: Array<Record<string, string>> = [];
  const row = (name: string, a: number, p: number, b: number | null, code = "") => rows.push({ code, name, amount: decimal(a, r.currency), previous: decimal(p, r.currency), budget: b === null ? "" : decimal(b, r.currency) });
  for (const l of r.income) row(l.name, l.amount_minor, l.previous_minor, l.budget_minor, l.code);
  row("Total income", r.totals.income, r.previous.income, r.budget?.income ?? null);
  for (const l of r.cogs) row(l.name, l.amount_minor, l.previous_minor, l.budget_minor, l.code);
  row("Gross profit", r.totals.gross_profit, r.previous.gross_profit, r.budget?.gross_profit ?? null);
  for (const l of r.expenses) row(l.name, l.amount_minor, l.previous_minor, l.budget_minor, l.code);
  row("Total expenses", r.totals.expenses, r.previous.expenses, r.budget?.expenses ?? null);
  return {
    title: "Profit and loss", subtitle: `${r.from} to ${r.to} · compared with ${r.previous_range.from} to ${r.previous_range.to} · ${r.currency}`,
    columns: [{ key: "code", label: "Code" }, { key: "name", label: "Account" }, { key: "amount", label: "This period", align: "right" }, { key: "previous", label: "Previous", align: "right" }, { key: "budget", label: "Budget", align: "right" }],
    rows,
    totals: { code: "", name: "Net profit", amount: decimal(r.totals.net_profit, r.currency), previous: decimal(r.previous.net_profit, r.currency), budget: r.budget ? decimal(r.budget.net_profit, r.currency) : "" },
  };
}

export function balanceSheetTable(r: Awaited<ReturnType<typeof getBalanceSheet>>): ReportTable {
  const rows: Array<Record<string, string>> = [];
  const section = (label: string, lines: BalanceSheet["assets"], total: number) => {
    for (const l of lines) rows.push({ section: label, code: l.code, name: l.name, amount: decimal(l.amount_minor, r.currency) });
    rows.push({ section: label, code: "", name: `Total ${label.toLowerCase()}`, amount: decimal(total, r.currency) });
  };
  section("Assets", r.assets, r.total_assets);
  section("Liabilities", r.liabilities, r.total_liabilities);
  section("Equity", r.equity, r.total_equity);
  return {
    title: "Balance sheet", subtitle: `As of ${r.as_of} · ${r.currency}`,
    columns: [{ key: "section", label: "Section" }, { key: "code", label: "Code" }, { key: "name", label: "Account" }, { key: "amount", label: "Amount", align: "right" }],
    rows,
    totals: { section: "", code: "", name: "Liabilities + equity", amount: decimal(r.total_liabilities + r.total_equity, r.currency) },
  };
}

const CASH_LABEL: Record<string, string> = {
  customer_receipts: "Receipts from customers", supplier_payments: "Payments to suppliers and expenses", payroll: "Payments to employees", taxes: "Taxes paid / refunded", other_operating: "Other operating",
};

export function cashFlowTable(r: Awaited<ReturnType<typeof getCashFlow>>): ReportTable {
  const rows: Array<Record<string, string>> = [{ name: "Opening cash", amount: decimal(r.opening_minor, r.currency) }];
  for (const o of r.operating) rows.push({ name: CASH_LABEL[o.category] ?? o.category, amount: decimal(o.amount_minor, r.currency) });
  rows.push({ name: "Net cash from operating activities", amount: decimal(r.operating_minor, r.currency) });
  rows.push({ name: "Net cash from investing activities", amount: decimal(r.investing_minor, r.currency) });
  rows.push({ name: "Net cash from financing activities", amount: decimal(r.financing_minor, r.currency) });
  rows.push({ name: "Net change in cash", amount: decimal(r.net_change_minor, r.currency) });
  return {
    title: "Cash flow statement", subtitle: `${r.from} to ${r.to} · direct method · ${r.currency}`,
    columns: [{ key: "name", label: "Line" }, { key: "amount", label: "Amount", align: "right" }],
    rows, totals: { name: "Closing cash", amount: decimal(r.closing_minor, r.currency) },
  };
}

export function generalLedgerTable(r: GeneralLedger): ReportTable {
  return {
    title: `General ledger: ${r.account.code} ${r.account.name}`, subtitle: `${r.from} to ${r.to} · opening ${decimal(r.opening_minor, r.currency)} · ${r.currency}`,
    columns: [{ key: "date", label: "Date" }, { key: "number", label: "Entry" }, { key: "memo", label: "Memo" }, { key: "debit", label: "Debit", align: "right" }, { key: "credit", label: "Credit", align: "right" }, { key: "balance", label: "Balance", align: "right" }],
    rows: r.lines.map((l) => ({ date: l.entry_date, number: `#${l.number}`, memo: l.memo ?? "", debit: l.debit_minor ? decimal(l.debit_minor, r.currency) : "", credit: l.credit_minor ? decimal(l.credit_minor, r.currency) : "", balance: decimal(l.balance_minor, r.currency) })),
    totals: { date: "", number: "", memo: "Closing balance", debit: "", credit: "", balance: decimal(r.closing_minor, r.currency) },
  };
}

export function tieOutTable(r: TieOut): ReportTable {
  return {
    title: "Sub-ledger tie-out", subtitle: `Tax window ${r.from} to ${r.to}`,
    columns: [{ key: "check", label: "Check" }, { key: "currency", label: "Currency" }, { key: "ledger", label: "Ledger", align: "right" }, { key: "subledger", label: "Sub-ledger", align: "right" }, { key: "variance", label: "Variance", align: "right" }],
    rows: r.rows.map((x) => ({ check: x.check, currency: x.currency, ledger: decimal(x.ledger_minor, x.currency), subledger: decimal(x.subledger_minor, x.currency), variance: decimal(x.variance_minor, x.currency) })),
    totals: null,
  };
}

/** A report table → CSV or PDF download response. */
export async function exportTable(dataId: string, table: ReportTable, format: "csv" | "pdf"): Promise<Response> {
  if (format === "csv") {
    const rows = table.totals ? [...table.rows, table.totals] : table.rows;
    return new Response(toCsv(rows, table.columns.map((c) => ({ key: c.key, label: c.label }))), {
      status: 200,
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${safeFileName(table.title, "csv")}"`, "Cache-Control": "private, no-store" },
    });
  }
  const [branding, business] = await Promise.all([getBranding(dataId).catch(() => null), businessName(dataId).catch(() => "")]);
  const bytes = renderTablePdf(
    { title: table.title, subtitle: table.subtitle, columns: table.columns, rows: table.rows, totals: table.totals ?? null, generated_at: new Date().toISOString(), maxRows: 2000 },
    { brand_name: branding?.brand_name ?? business, primary_color: branding?.primary_color ?? null },
    { business }
  );
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength), "Content-Disposition": `attachment; filename="${safeFileName(table.title, "pdf")}"`, "Cache-Control": "private, no-store" },
  });
}

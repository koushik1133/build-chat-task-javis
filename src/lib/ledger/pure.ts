import { addDaysYmd, daysBetween, isYmd, periodEnd, periodKeyOf, periodStart, round, type AccountSubtype, type AccountType } from "./types";

/**
 * Pure aggregations for the financial statements and the bank matcher
 * (no DB, no clock). All amounts are base-currency minor units.
 */

export interface BalanceRow {
  account_id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  debit_minor: number;
  credit_minor: number;
}

/* ─── trial balance ────────────────────────────────────────────────────── */

export interface TrialBalanceRow extends BalanceRow {
  /** Net balance shown in the debit or the credit column. */
  balance_debit: number;
  balance_credit: number;
}
export interface TrialBalance {
  rows: TrialBalanceRow[];
  total_debit: number;
  total_credit: number;
  balanced: boolean;
}

export function trialBalance(rows: readonly BalanceRow[]): TrialBalance {
  const out: TrialBalanceRow[] = [];
  let total_debit = 0;
  let total_credit = 0;
  for (const r of [...rows].sort((a, b) => a.code.localeCompare(b.code))) {
    const net = r.debit_minor - r.credit_minor;
    if (net === 0 && r.debit_minor === 0) continue;
    const row = { ...r, balance_debit: net > 0 ? net : 0, balance_credit: net < 0 ? -net : 0 };
    total_debit += row.balance_debit;
    total_credit += row.balance_credit;
    out.push(row);
  }
  return { rows: out, total_debit, total_credit, balanced: total_debit === total_credit };
}

/* ─── profit & loss ────────────────────────────────────────────────────── */

export interface PnlLine {
  account_id: string;
  code: string;
  name: string;
  amount_minor: number;
  previous_minor: number;
  budget_minor: number | null;
}
export interface PnlTotals {
  income: number;
  cogs: number;
  gross_profit: number;
  expenses: number;
  net_profit: number;
}
export interface ProfitAndLoss {
  income: PnlLine[];
  cogs: PnlLine[];
  expenses: PnlLine[];
  totals: PnlTotals;
  previous: PnlTotals;
  budget: PnlTotals | null;
}

function pnlTotals(income: number, cogs: number, expenses: number): PnlTotals {
  return { income, cogs, gross_profit: income - cogs, expenses, net_profit: income - cogs - expenses };
}

/**
 * Income is shown credit-positive, costs debit-positive. `budget` is keyed by
 * account id in the same presentation sign (a revenue budget is positive).
 */
export function profitAndLoss(current: readonly BalanceRow[], previous: readonly BalanceRow[], budget: ReadonlyMap<string, number> | null = null): ProfitAndLoss {
  const prev = new Map(previous.map((r) => [r.account_id, r]));
  const seen = new Set<string>();
  const income: PnlLine[] = [];
  const cogs: PnlLine[] = [];
  const expenses: PnlLine[] = [];
  const amount = (r: BalanceRow | undefined): number => (!r ? 0 : r.type === "income" ? r.credit_minor - r.debit_minor : r.debit_minor - r.credit_minor);
  const push = (r: BalanceRow, cur: BalanceRow | undefined) => {
    if (r.type !== "income" && r.type !== "expense") return;
    if (seen.has(r.account_id)) return;
    seen.add(r.account_id);
    const line: PnlLine = { account_id: r.account_id, code: r.code, name: r.name, amount_minor: amount(cur), previous_minor: amount(prev.get(r.account_id)), budget_minor: budget ? budget.get(r.account_id) ?? null : null };
    if (line.amount_minor === 0 && line.previous_minor === 0 && !line.budget_minor) return;
    (r.type === "income" ? income : r.subtype === "cogs" ? cogs : expenses).push(line);
  };
  for (const r of current) push(r, r);
  for (const r of previous) push(r, undefined);
  const byCode = (a: PnlLine, b: PnlLine) => a.code.localeCompare(b.code);
  income.sort(byCode); cogs.sort(byCode); expenses.sort(byCode);
  const sum = (ls: PnlLine[], k: "amount_minor" | "previous_minor") => ls.reduce((a, l) => a + l[k], 0);
  const bsum = (ls: PnlLine[]) => ls.reduce((a, l) => a + (l.budget_minor ?? 0), 0);
  return {
    income, cogs, expenses,
    totals: pnlTotals(sum(income, "amount_minor"), sum(cogs, "amount_minor"), sum(expenses, "amount_minor")),
    previous: pnlTotals(sum(income, "previous_minor"), sum(cogs, "previous_minor"), sum(expenses, "previous_minor")),
    budget: budget && budget.size > 0 ? pnlTotals(bsum(income), bsum(cogs), bsum(expenses)) : null,
  };
}

/**
 * The comparison range for a P&L: whole calendar months compare with the same
 * number of months immediately before; any other range with the equal-length
 * span of days before it.
 */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const wholeMonths = from === periodStart(periodKeyOf(from)) && to === periodEnd(periodKeyOf(to));
  if (wholeMonths) {
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7))) + 1;
    const d = new Date(`${from}T00:00:00.000Z`);
    d.setUTCMonth(d.getUTCMonth() - months);
    const pFrom = d.toISOString().slice(0, 10);
    return { from: pFrom, to: addDaysYmd(from, -1) };
  }
  const len = daysBetween(from, to) + 1;
  return { from: addDaysYmd(from, -len), to: addDaysYmd(from, -1) };
}

/** Period keys (YYYY-MM) touched by an inclusive date range. */
export function periodKeysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  if (!isYmd(from) || !isYmd(to) || to < from) return out;
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const end = periodKeyOf(to);
  for (let i = 0; i < 240; i++) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push(key);
    if (key === end) break;
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/* ─── balance sheet ────────────────────────────────────────────────────── */

export interface SheetLine {
  account_id: string | null;
  code: string;
  name: string;
  amount_minor: number;
}
export interface BalanceSheet {
  assets: SheetLine[];
  liabilities: SheetLine[];
  equity: SheetLine[];
  total_assets: number;
  total_liabilities: number;
  total_equity: number;
  /** Net income of all periods up to the date, not yet closed into equity. */
  retained_earnings_computed: number;
  balanced: boolean;
}

/** `rows` are cumulative balances up to the as-of date for every account type. */
export function balanceSheet(rows: readonly BalanceRow[], retainedLabel = "Retained earnings (computed)"): BalanceSheet {
  const assets: SheetLine[] = [];
  const liabilities: SheetLine[] = [];
  const equity: SheetLine[] = [];
  let earnings = 0;
  for (const r of [...rows].sort((a, b) => a.code.localeCompare(b.code))) {
    const net = r.debit_minor - r.credit_minor;
    if (r.type === "income" || r.type === "expense") {
      earnings += -net;
      continue;
    }
    if (net === 0) continue;
    const l: SheetLine = { account_id: r.account_id, code: r.code, name: r.name, amount_minor: r.type === "asset" ? net : -net };
    (r.type === "asset" ? assets : r.type === "liability" ? liabilities : equity).push(l);
  }
  if (earnings !== 0) equity.push({ account_id: null, code: "", name: retainedLabel, amount_minor: earnings });
  const total = (ls: SheetLine[]) => ls.reduce((a, l) => a + l.amount_minor, 0);
  const total_assets = total(assets);
  const total_liabilities = total(liabilities);
  const total_equity = total(equity);
  return { assets, liabilities, equity, total_assets, total_liabilities, total_equity, retained_earnings_computed: earnings, balanced: total_assets === total_liabilities + total_equity };
}

/* ─── cash flow (direct method) ────────────────────────────────────────── */

export interface CashLine {
  entry_id: string;
  type: AccountType;
  subtype: AccountSubtype;
  base_debit_minor: number;
  base_credit_minor: number;
}
export type CashCategory =
  | "customer_receipts" | "supplier_payments" | "payroll" | "taxes" | "other_operating"
  | "investing" | "financing";
export interface CashFlow {
  opening_minor: number;
  closing_minor: number;
  net_change_minor: number;
  operating: Array<{ category: CashCategory; amount_minor: number }>;
  investing_minor: number;
  financing_minor: number;
  operating_minor: number;
  /** closing − opening equals the classified movements. */
  reconciles: boolean;
}

export function cashCategory(type: AccountType, subtype: AccountSubtype): CashCategory {
  if (subtype === "receivable" || subtype === "revenue" || subtype === "deferred_revenue" || subtype === "gift_card_liability" || subtype === "loyalty_liability") return "customer_receipts";
  if (subtype === "payroll") return "payroll";
  if (subtype === "tax_payable" || subtype === "tax_receivable") return "taxes";
  if (subtype === "payable" || subtype === "cogs" || subtype === "inventory") return "supplier_payments";
  if (type === "equity") return "financing";
  if (type === "income") return "customer_receipts";
  if (type === "expense") return "supplier_payments";
  if (type === "liability") return "financing";
  return "investing";
}

/**
 * Direct method: for every entry that touches a bank account, each non-bank
 * line explains part of the cash movement (credit − debit, because the entry
 * balances). Bank-to-bank transfers net to zero and drop out.
 */
export function cashFlow(lines: readonly CashLine[], openingMinor: number): CashFlow {
  const byEntry = new Map<string, CashLine[]>();
  for (const l of lines) {
    const arr = byEntry.get(l.entry_id);
    if (arr) arr.push(l);
    else byEntry.set(l.entry_id, [l]);
  }
  const cats = new Map<CashCategory, number>();
  let net = 0;
  for (const group of byEntry.values()) {
    if (!group.some((l) => l.subtype === "bank")) continue;
    for (const l of group) {
      if (l.subtype === "bank") {
        net += l.base_debit_minor - l.base_credit_minor;
        continue;
      }
      const c = cashCategory(l.type, l.subtype);
      cats.set(c, (cats.get(c) ?? 0) + l.base_credit_minor - l.base_debit_minor);
    }
  }
  const order: CashCategory[] = ["customer_receipts", "supplier_payments", "payroll", "taxes", "other_operating"];
  const operating = order.map((category) => ({ category, amount_minor: cats.get(category) ?? 0 })).filter((r) => r.amount_minor !== 0);
  const operating_minor = operating.reduce((a, r) => a + r.amount_minor, 0);
  const investing_minor = cats.get("investing") ?? 0;
  const financing_minor = cats.get("financing") ?? 0;
  return {
    opening_minor: openingMinor, closing_minor: openingMinor + net, net_change_minor: net, operating, operating_minor, investing_minor, financing_minor,
    reconciles: net === operating_minor + investing_minor + financing_minor,
  };
}

/* ─── general ledger ───────────────────────────────────────────────────── */

export interface GlLine {
  entry_id: string;
  number: number;
  entry_date: string;
  memo: string | null;
  debit_minor: number;
  credit_minor: number;
}
export function withRunningBalance<T extends GlLine>(openingMinor: number, lines: readonly T[]): Array<T & { balance_minor: number }> {
  let bal = openingMinor;
  return lines.map((l) => {
    bal += l.debit_minor - l.credit_minor;
    return { ...l, balance_minor: bal };
  });
}

/* ─── tie-outs ─────────────────────────────────────────────────────────── */

export interface TieOutRow {
  check: "receivables" | "payables" | "tax";
  currency: string;
  ledger_minor: number;
  subledger_minor: number;
  variance_minor: number;
  ok: boolean;
}
export function tieOutRows(check: TieOutRow["check"], ledger: ReadonlyMap<string, number>, sub: ReadonlyMap<string, number>): TieOutRow[] {
  const currencies = Array.from(new Set([...ledger.keys(), ...sub.keys()])).sort();
  return currencies
    .map((currency) => {
      const l = ledger.get(currency) ?? 0;
      const s = sub.get(currency) ?? 0;
      return { check, currency, ledger_minor: l, subledger_minor: s, variance_minor: l - s, ok: l === s };
    })
    .filter((r) => r.ledger_minor !== 0 || r.subledger_minor !== 0);
}

/* ─── bank statement import ────────────────────────────────────────────── */

export interface BankColumnMap {
  date: number;
  description: number;
  amount: number;
  debit: number;
  credit: number;
  reference: number;
  balance: number;
}

const norm = (h: string): string => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function findCol(headers: readonly string[], patterns: readonly RegExp[], taken: Set<number>): number {
  for (const p of patterns) {
    const i = headers.findIndex((h, idx) => !taken.has(idx) && p.test(norm(h)));
    if (i >= 0) {
      taken.add(i);
      return i;
    }
  }
  return -1;
}

/** Heuristic column mapping for common bank export layouts; -1 = not present. */
export function guessBankColumns(headers: readonly string[]): BankColumnMap {
  const taken = new Set<number>();
  const date = findCol(headers, [/^(transaction |posting |posted |value |booking )?date$/, /date/, /^posted( at)?$/], taken);
  const debit = findCol(headers, [/^(debit|withdrawal|withdrawals|money out|paid out|dr)( amount)?$/, /debit|withdraw|paid out|money out/], taken);
  const credit = findCol(headers, [/^(credit|deposit|deposits|money in|paid in|cr)( amount)?$/, /credit|deposit|paid in|money in/], taken);
  const amount = findCol(headers, [/^(amount|transaction amount|value)$/, /amount/], taken);
  const balance = findCol(headers, [/balance/], taken);
  const reference = findCol(headers, [/^(reference|ref|ref no|reference number|cheque number|check number|transaction id|utr)$/, /reference|\bref\b|cheque|check no|utr/], taken);
  const description = findCol(headers, [/^(description|details|narration|particulars|memo|payee|transaction details)$/, /descr|detail|narrat|particular|memo|payee|name/], taken);
  return { date, description, amount, debit, credit, reference, balance };
}

/** "1,234.56", "1.234,56", "(45.00)", "-12,50", "₹ 1,00,000.00", "45.00 CR/DR" → minor units; null when not a number. */
export function parseBankAmount(raw: string | null | undefined, decimals = 2): number | null {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (/\bdr\b/i.test(s)) negative = true;
  s = s.replace(/\b(cr|dr)\b/gi, "").replace(/[^\d.,\-+]/g, "");
  if (s.startsWith("-") || s.endsWith("-")) negative = true;
  s = s.replace(/[-+]/g, "");
  if (!/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let intPart = s;
  let frac = "";
  // Decimal mark: with both separators the later one; a lone repeated separator is thousands;
  // a lone comma followed by exactly three digits is thousands ("1,234"), anything else is decimal.
  let decimalAt = -1;
  if (lastDot >= 0 && lastComma >= 0) decimalAt = Math.max(lastDot, lastComma);
  else if (lastDot >= 0) decimalAt = s.indexOf(".") === lastDot ? lastDot : -1;
  else if (lastComma >= 0) decimalAt = s.indexOf(",") === lastComma && s.length - lastComma - 1 !== 3 ? lastComma : -1;
  if (decimalAt >= 0) {
    intPart = s.slice(0, decimalAt);
    frac = s.slice(decimalAt + 1);
  }
  intPart = intPart.replace(/[.,]/g, "");
  const scale = 10 ** decimals;
  const value = Number(intPart || "0") * scale + round(Number(`0.${frac || "0"}`) * scale);
  if (!Number.isFinite(value)) return null;
  return negative ? -value : value;
}

export type BankDateOrder = "dmy" | "mdy";

/** Decide day-first vs month-first from the data (a part > 12 settles it); day-first when ambiguous. */
export function detectDateOrder(samples: readonly string[]): BankDateOrder {
  for (const s of samples) {
    const m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-]\d{2,4}/.exec(s.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) return "dmy";
    if (Number(m[2]) > 12) return "mdy";
  }
  return "dmy";
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function parseBankDate(raw: string | null | undefined, order: BankDateOrder = "dmy"): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/.exec(s);
  if (r) {
    y = Number(r[1]); m = Number(r[2]); d = Number(r[3]);
  } else if ((r = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/.exec(s))) {
    const a = Number(r[1]);
    const b = Number(r[2]);
    y = Number(r[3]);
    if (y < 100) y += 2000;
    if (order === "dmy") { d = a; m = b; } else { m = a; d = b; }
  } else if ((r = /^(\d{1,2})[\s\-]([A-Za-z]{3})[A-Za-z]*[\s\-,]+(\d{2,4})/.exec(s))) {
    d = Number(r[1]); m = MONTHS.indexOf(r[2].toLowerCase()) + 1; y = Number(r[3]);
    if (y < 100) y += 2000;
  } else if ((r = /^([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{4})/.exec(s))) {
    m = MONTHS.indexOf(r[1].toLowerCase()) + 1; d = Number(r[2]); y = Number(r[3]);
  } else {
    return null;
  }
  const ymd = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isYmd(ymd) ? ymd : null;
}

export interface BankRow {
  posted_at: string;
  description: string;
  amount_minor: number;
  reference: string | null;
  balance_minor: number | null;
}

export interface MappedBankRows {
  rows: BankRow[];
  skipped: number;
  errors: Array<{ row: number; message: string }>;
}

/** Apply a column map to parsed CSV rows. Rows without a date or amount are skipped and reported. */
export function mapBankRows(rows: readonly string[][], map: BankColumnMap, opts: { dateOrder?: BankDateOrder; decimals?: number } = {}): MappedBankRows {
  const order = opts.dateOrder ?? detectDateOrder(map.date >= 0 ? rows.map((r) => r[map.date] ?? "") : []);
  const out: BankRow[] = [];
  const errors: MappedBankRows["errors"] = [];
  const cell = (r: readonly string[], i: number): string => (i >= 0 ? (r[i] ?? "").trim() : "");
  rows.forEach((r, idx) => {
    const posted_at = parseBankDate(cell(r, map.date), order);
    let amount: number | null = null;
    if (map.amount >= 0) amount = parseBankAmount(cell(r, map.amount), opts.decimals);
    if (amount === null && (map.debit >= 0 || map.credit >= 0)) {
      const debit = parseBankAmount(cell(r, map.debit), opts.decimals);
      const credit = parseBankAmount(cell(r, map.credit), opts.decimals);
      if (debit !== null || credit !== null) amount = Math.abs(credit ?? 0) - Math.abs(debit ?? 0);
    }
    if (!posted_at || amount === null) {
      if (r.some((c) => c.trim())) errors.push({ row: idx + 2, message: !posted_at ? "Unrecognised date" : "Unrecognised amount" });
      return;
    }
    out.push({ posted_at, description: cell(r, map.description).slice(0, 500), amount_minor: amount, reference: cell(r, map.reference).slice(0, 120) || null, balance_minor: parseBankAmount(cell(r, map.balance), opts.decimals) });
  });
  return { rows: out, skipped: errors.length, errors: errors.slice(0, 50) };
}

/**
 * Stable identity of a bank line for dedupe on re-import. Identical lines on
 * the same day (two coffees, same price) get an occurrence index so both are kept.
 */
export function bankLineKeys(rows: readonly BankRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = [r.posted_at, r.amount_minor, r.description.toLowerCase().replace(/\s+/g, " ").trim(), (r.reference ?? "").toLowerCase()].join("|");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}|${n}`;
  });
}

/* ─── matcher ──────────────────────────────────────────────────────────── */

export interface MatchCandidate {
  entry_id: string;
  number: number;
  entry_date: string;
  memo: string | null;
  /** Signed cash effect of the entry on bank-type accounts (debit − credit) in the statement currency. */
  amount_minor: number;
  /** Document numbers / references that identify the entry (invoice number, bill number, provider ref). */
  refs?: string[];
}
export interface MatchSuggestion extends MatchCandidate {
  score: number;
  reasons: string[];
}

export const MATCH_WINDOW_DAYS = 3;

const tokens = (s: string): string[] => s.toUpperCase().match(/[A-Z0-9][A-Z0-9\-\/]{2,}/g) ?? [];

/**
 * Rank journal entries for a bank line. The amount must match exactly and the
 * dates must be within ±3 days; a document number or reference found in the
 * bank description lifts the candidate to the top.
 */
export function rankMatches(line: { amount_minor: number; posted_at: string; description: string | null; reference: string | null }, candidates: readonly MatchCandidate[]): MatchSuggestion[] {
  const hay = `${line.description ?? ""} ${line.reference ?? ""}`.toUpperCase();
  const hayTokens = new Set(tokens(hay));
  const out: MatchSuggestion[] = [];
  for (const c of candidates) {
    if (c.amount_minor !== line.amount_minor) continue;
    const gap = Math.abs(daysBetween(c.entry_date, line.posted_at));
    if (gap > MATCH_WINDOW_DAYS) continue;
    const reasons = ["Same amount"];
    let score = 60 + (MATCH_WINDOW_DAYS - gap) * 5;
    reasons.push(gap === 0 ? "Same day" : `${gap} day${gap === 1 ? "" : "s"} apart`);
    const refs = [...(c.refs ?? []), ...tokens(c.memo ?? "").filter((t) => /\d/.test(t) && /[A-Z]/.test(t))];
    const hit = refs.find((r) => r && r.length >= 3 && (hayTokens.has(r.toUpperCase()) || hay.includes(r.toUpperCase())));
    if (hit) {
      score += 25;
      reasons.push(`Reference ${hit}`);
    }
    out.push({ ...c, score: Math.min(score, 100), reasons });
  }
  return out.sort((a, b) => b.score - a.score || a.entry_date.localeCompare(b.entry_date) || a.number - b.number);
}

/**
 * Built-in bookkeeping: shared types and constants (pure, client-safe).
 *
 * Sign convention used everywhere: a balance is `debit - credit`. Assets and
 * expenses are normally positive, liabilities / equity / income negative; the
 * reports flip the sign of the credit-normal groups for display.
 */

export const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ACCOUNT_SUBTYPES = [
  "bank", "receivable", "payable", "tax_payable", "tax_receivable", "inventory", "cogs", "revenue", "deferred_revenue",
  "gift_card_liability", "loyalty_liability", "payroll", "rounding", "fx_gain_loss", "retained_earnings", "other",
] as const;
export type AccountSubtype = (typeof ACCOUNT_SUBTYPES)[number];

/** Stable roles the posting rules refer to; each maps to one seeded system account. */
export const ACCOUNT_KEYS = [
  "bank", "clearing", "cash_drawer", "ar", "inventory", "tax_receivable", "accumulated_depreciation",
  "ap", "grni", "tax_payable", "gift_card_liability", "loyalty_liability", "payroll_payable", "employee_payable", "customer_deposits", "deposits_held", "owner_payable", "deferred_revenue",
  "equity", "retained_earnings",
  "revenue", "owner_distributions", "other_income", "discounts",
  "cogs", "purchases", "inventory_adjustment",
  "exp_general", "exp_materials", "exp_subcontractor", "exp_travel", "exp_fuel", "exp_equipment", "exp_software",
  "exp_marketing", "exp_meals", "exp_fees", "payroll_expense", "exp_depreciation", "promotions", "cash_over_short", "fx_gain_loss", "rounding",
] as const;
export type AccountKey = (typeof ACCOUNT_KEYS)[number];

export type EntryStatus = "draft" | "posted" | "reversed";
export const SOURCE_KINDS = [
  "manual", "invoice", "payment", "refund", "credit_note", "expense", "bill", "bill_payment", "stock", "gift_card", "payroll",
  "pos_sale", "pos_refund", "pos_cash", "pos_session", "expense_reclass", "claim_payment", "donation", "donation_refund", "depreciation", "commission", "commission_payment", "deposit",
  "property_deposit", "owner_statement", "owner_payout", "debit_note", "fx_difference",
  "bank_line", "bank_transfer", "reversal",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface LedgerAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  currency: string | null;
  is_system: boolean;
  system_key: AccountKey | null;
  archived_at: string | null;
  created_at: string;
}

export interface JournalLine {
  id: string;
  entry_id: string;
  account_id: string;
  account_code?: string;
  account_name?: string;
  debit_minor: number;
  credit_minor: number;
  currency: string;
  base_debit_minor: number;
  base_credit_minor: number;
  contact_id: string | null;
  tax_rate_id: string | null;
  memo: string | null;
  line_no: number;
}

export interface JournalEntry {
  id: string;
  number: number;
  entry_date: string;
  memo: string | null;
  source_kind: SourceKind | string;
  source_id: string;
  source_event_id: string;
  status: EntryStatus;
  reverses_id: string | null;
  period_key: string;
  currency: string;
  fx_rate: string;
  created_by: string | null;
  created_at: string;
  posted_at: string | null;
  total_minor?: number;
  lines?: JournalLine[];
}

/** One line produced by a posting rule; `account` is a role, resolved to an account id at post time. */
export interface RuleLine {
  account: AccountKey;
  debit: number;
  credit: number;
  memo?: string | null;
  contact_id?: string | null;
  tax_rate_id?: string | null;
  /** Explicit base-currency amounts (FX settlement); when absent they are derived from the entry rate. */
  base_debit?: number;
  base_credit?: number;
}

export interface RuleEntry {
  source_kind: SourceKind;
  source_id: string;
  source_event_id: string;
  entry_date: string;
  currency: string;
  memo: string;
  lines: RuleLine[];
}

export interface LedgerSettings {
  enabled: boolean;
  base_currency: string;
  start_date: string | null;
  enabled_at: string | null;
}

export class LedgerError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

export class UnbalancedEntryError extends LedgerError {
  constructor(debit: number, credit: number) {
    super(422, "unbalanced_entry", `Journal entry is not balanced: debits ${debit} ≠ credits ${credit}`);
  }
}

export class PeriodClosedError extends LedgerError {
  constructor(public readonly periodKey: string) {
    super(409, "period_closed", `Period ${periodKey} is closed. Reopen it or use a date in an open period.`);
  }
}

export const round = (n: number): number => Math.floor(n + 0.5);
/** Symmetric half-away-from-zero rounding (amounts can be negative when converting deltas). */
export const roundSigned = (n: number): number => (n < 0 ? -round(-n) : round(n));

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export function isYmd(v: unknown): v is string {
  if (typeof v !== "string" || !YMD.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
/** Calendar date (UTC) of any timestamp-ish value. */
export function toYmd(v: string | Date | null | undefined, fallback?: string): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "string") {
    if (YMD.test(v.slice(0, 10)) && v.length === 10) return v;
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return fallback ?? new Date().toISOString().slice(0, 10);
}
export const periodKeyOf = (ymd: string): string => ymd.slice(0, 7);
export function isPeriodKey(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}
export function nextPeriodKey(key: string): string {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
export function periodStart(key: string): string {
  return `${key}-01`;
}
export function periodEnd(key: string): string {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((new Date(`${b}T00:00:00.000Z`).getTime() - new Date(`${a}T00:00:00.000Z`).getTime()) / 86_400_000);
}

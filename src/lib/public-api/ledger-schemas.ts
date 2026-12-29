import { z } from "zod";
import { Id, ListQuery } from "./schemas";
import { CalendarDate } from "@/lib/validation/calendar-date";

/** API v1 schemas for the built-in books (Phase 12). Amounts are minor units; report figures are in the books' base currency. */

const AccountType = z.enum(["asset", "liability", "equity", "income", "expense"]);

export const LedgerAccountListQuery = ListQuery.extend({
  as_of: CalendarDate.optional().describe("Balances as of this date (YYYY-MM-DD)"),
  archived: z.enum(["true", "false"]).optional(),
});
export const LedgerAccount = z.object({
  id: Id,
  code: z.string(),
  name: z.string(),
  type: AccountType,
  subtype: z.string(),
  currency: z.string().nullable(),
  is_system: z.boolean(),
  system_key: z.string().nullable(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  balance_minor: z.number().int().describe("Base currency, debit minus credit"),
});

export const JournalEntryListQuery = ListQuery.extend({
  status: z.enum(["draft", "posted", "reversed"]).optional(),
  source_kind: z.string().max(40).optional(),
  account_id: Id.optional(),
  from: CalendarDate.optional(),
  to: CalendarDate.optional(),
});
export const JournalLine = z.object({
  id: Id,
  account_id: Id,
  account_code: z.string().optional(),
  account_name: z.string().optional(),
  debit_minor: z.number().int(),
  credit_minor: z.number().int(),
  currency: z.string(),
  base_debit_minor: z.number().int(),
  base_credit_minor: z.number().int(),
  contact_id: z.string().nullable(),
  tax_rate_id: z.string().nullable(),
  memo: z.string().nullable(),
  line_no: z.number().int(),
});
export const JournalEntry = z.object({
  id: Id,
  number: z.number().int(),
  entry_date: CalendarDate,
  memo: z.string().nullable(),
  source_kind: z.string(),
  source_id: z.string(),
  status: z.enum(["draft", "posted", "reversed"]),
  reverses_id: z.string().nullable(),
  period_key: z.string(),
  currency: z.string(),
  fx_rate: z.string(),
  posted_at: z.string().nullable(),
  created_at: z.string(),
  total_minor: z.number().int().optional(),
  lines: z.array(JournalLine).optional(),
});

export const AsOfQuery = z.object({ as_of: CalendarDate.optional().describe("YYYY-MM-DD (default today)") });
export const RangeQuery = z.object({ from: CalendarDate.optional().describe("YYYY-MM-DD (default first day of this month)"), to: CalendarDate.optional().describe("YYYY-MM-DD (default today)") });

export const TrialBalance = z.object({
  as_of: CalendarDate,
  currency: z.string(),
  rows: z.array(z.object({ account_id: z.string(), code: z.string(), name: z.string(), type: AccountType, balance_debit: z.number().int(), balance_credit: z.number().int() })),
  total_debit: z.number().int(),
  total_credit: z.number().int(),
  balanced: z.boolean(),
});

const PnlLine = z.object({ account_id: z.string(), code: z.string(), name: z.string(), amount_minor: z.number().int(), previous_minor: z.number().int(), budget_minor: z.number().int().nullable() });
const PnlTotals = z.object({ income: z.number().int(), cogs: z.number().int(), gross_profit: z.number().int(), expenses: z.number().int(), net_profit: z.number().int() });
export const ProfitAndLoss = z.object({
  from: CalendarDate,
  to: CalendarDate,
  previous_range: z.object({ from: CalendarDate, to: CalendarDate }),
  currency: z.string(),
  income: z.array(PnlLine),
  cogs: z.array(PnlLine),
  expenses: z.array(PnlLine),
  totals: PnlTotals,
  previous: PnlTotals,
  budget: PnlTotals.nullable(),
});

const SheetLine = z.object({ account_id: z.string().nullable(), code: z.string(), name: z.string(), amount_minor: z.number().int() });
export const BalanceSheet = z.object({
  as_of: CalendarDate,
  currency: z.string(),
  assets: z.array(SheetLine),
  liabilities: z.array(SheetLine),
  equity: z.array(SheetLine),
  total_assets: z.number().int(),
  total_liabilities: z.number().int(),
  total_equity: z.number().int(),
  retained_earnings_computed: z.number().int(),
  balanced: z.boolean(),
});

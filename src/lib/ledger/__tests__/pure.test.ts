import { describe, expect, it } from "vitest";
import {
  balanceSheet, bankLineKeys, cashFlow, detectDateOrder, guessBankColumns, mapBankRows, parseBankAmount, parseBankDate, periodKeysBetween,
  previousRange, profitAndLoss, rankMatches, tieOutRows, trialBalance, withRunningBalance, type BalanceRow,
} from "@/lib/ledger/pure";
import { nextPeriodKey, periodEnd } from "@/lib/ledger/types";

const row = (code: string, type: BalanceRow["type"], debit: number, credit: number, subtype: BalanceRow["subtype"] = "other"): BalanceRow => ({ account_id: code, code, name: code, type, subtype, debit_minor: debit, credit_minor: credit });

/** A small balanced set of books: owner put in 10,000; sold 5,000 (+500 tax); paid 2,000 expenses; bought 1,000 stock. */
const BOOKS: BalanceRow[] = [
  row("1000", "asset", 10000 + 5500, 2000 + 1000, "bank"),
  row("1200", "asset", 1000, 0, "inventory"),
  row("2100", "liability", 0, 500, "tax_payable"),
  row("3000", "equity", 0, 10000),
  row("4000", "income", 0, 5000, "revenue"),
  row("6000", "expense", 2000, 0),
];

describe("statements", () => {
  it("trial balance always sums to zero for balanced books", () => {
    const tb = trialBalance(BOOKS);
    expect(tb.total_debit).toBe(tb.total_credit);
    expect(tb.balanced).toBe(true);
    expect(tb.rows.find((r) => r.code === "1000")).toMatchObject({ balance_debit: 12500, balance_credit: 0 });
  });

  it("trial balance flags unbalanced input", () => {
    expect(trialBalance([row("1000", "asset", 100, 0), row("4000", "income", 0, 90)]).balanced).toBe(false);
  });

  it("balance sheet equation holds with computed retained earnings", () => {
    const bs = balanceSheet(BOOKS);
    expect(bs.retained_earnings_computed).toBe(3000);
    expect(bs.total_assets).toBe(13500);
    expect(bs.total_liabilities + bs.total_equity).toBe(13500);
    expect(bs.balanced).toBe(true);
  });

  it("P&L with previous period and budget", () => {
    const pnl = profitAndLoss(BOOKS, [row("4000", "income", 0, 4000, "revenue"), row("5000", "expense", 1000, 0, "cogs")], new Map([["4000", 6000]]));
    expect(pnl.totals).toEqual({ income: 5000, cogs: 0, gross_profit: 5000, expenses: 2000, net_profit: 3000 });
    expect(pnl.previous).toEqual({ income: 4000, cogs: 1000, gross_profit: 3000, expenses: 0, net_profit: 3000 });
    expect(pnl.budget?.income).toBe(6000);
    expect(pnl.cogs.map((l) => l.code)).toEqual(["5000"]);
  });

  it("P&L period boundaries: whole months compare with the months before, other ranges with equal days", () => {
    expect(previousRange("2026-03-01", "2026-03-31")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(previousRange("2026-01-01", "2026-03-31")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(previousRange("2026-03-10", "2026-03-19")).toEqual({ from: "2026-02-28", to: "2026-03-09" });
    expect(periodKeysBetween("2025-11-15", "2026-02-01")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(periodEnd("2024-02")).toBe("2024-02-29");
    expect(nextPeriodKey("2026-12")).toBe("2027-01");
  });

  it("cash flow (direct) reconciles to the change in cash and drops bank transfers", () => {
    const cf = cashFlow(
      [
        { entry_id: "a", type: "asset", subtype: "bank", base_debit_minor: 5500, base_credit_minor: 0 },
        { entry_id: "a", type: "asset", subtype: "receivable", base_debit_minor: 0, base_credit_minor: 5500 },
        { entry_id: "b", type: "expense", subtype: "other", base_debit_minor: 2000, base_credit_minor: 0 },
        { entry_id: "b", type: "asset", subtype: "bank", base_debit_minor: 0, base_credit_minor: 2000 },
        { entry_id: "c", type: "asset", subtype: "bank", base_debit_minor: 1000, base_credit_minor: 0 },
        { entry_id: "c", type: "asset", subtype: "bank", base_debit_minor: 0, base_credit_minor: 1000 },
        { entry_id: "d", type: "equity", subtype: "other", base_debit_minor: 0, base_credit_minor: 10000 },
        { entry_id: "d", type: "asset", subtype: "bank", base_debit_minor: 10000, base_credit_minor: 0 },
      ],
      100
    );
    expect(cf.net_change_minor).toBe(13500);
    expect(cf.closing_minor).toBe(13600);
    expect(cf.operating).toEqual([{ category: "customer_receipts", amount_minor: 5500 }, { category: "supplier_payments", amount_minor: -2000 }]);
    expect(cf.financing_minor).toBe(10000);
    expect(cf.reconciles).toBe(true);
  });

  it("running balance and tie-out rows", () => {
    expect(withRunningBalance(100, [{ entry_id: "1", number: 1, entry_date: "2026-01-01", memo: null, debit_minor: 50, credit_minor: 0 }, { entry_id: "2", number: 2, entry_date: "2026-01-02", memo: null, debit_minor: 0, credit_minor: 30 }]).map((l) => l.balance_minor)).toEqual([150, 120]);
    const rows = tieOutRows("receivables", new Map([["USD", 100], ["EUR", 5]]), new Map([["USD", 100], ["EUR", 0]]));
    expect(rows.find((r) => r.currency === "USD")?.ok).toBe(true);
    expect(rows.find((r) => r.currency === "EUR")).toMatchObject({ ok: false, variance_minor: 5 });
  });
});

describe("bank statement parsing", () => {
  it("parses common amount formats", () => {
    expect(parseBankAmount("1,234.56")).toBe(123456);
    expect(parseBankAmount("1.234,56")).toBe(123456);
    expect(parseBankAmount("(45.00)")).toBe(-4500);
    expect(parseBankAmount("-12,50")).toBe(-1250);
    expect(parseBankAmount("₹ 1,00,000.00")).toBe(10000000);
    expect(parseBankAmount("45.00 DR")).toBe(-4500);
    expect(parseBankAmount("1,234")).toBe(123400);
    expect(parseBankAmount("12")).toBe(1200);
    expect(parseBankAmount("")).toBeNull();
    expect(parseBankAmount("n/a")).toBeNull();
  });

  it("parses dates with day/month order detection", () => {
    expect(parseBankDate("2026-03-05")).toBe("2026-03-05");
    expect(parseBankDate("05/03/2026", "dmy")).toBe("2026-03-05");
    expect(parseBankDate("03/05/2026", "mdy")).toBe("2026-03-05");
    expect(parseBankDate("5 Mar 2026")).toBe("2026-03-05");
    expect(parseBankDate("Mar 5, 2026")).toBe("2026-03-05");
    expect(parseBankDate("31/02/2026")).toBeNull();
    expect(detectDateOrder(["03/05/2026", "03/25/2026"])).toBe("mdy");
    expect(detectDateOrder(["25/03/2026"])).toBe("dmy");
  });

  it("guesses columns for amount and debit/credit layouts", () => {
    expect(guessBankColumns(["Date", "Description", "Amount", "Balance"])).toMatchObject({ date: 0, description: 1, amount: 2, balance: 3, debit: -1, credit: -1 });
    const m = guessBankColumns(["Txn Date", "Narration", "Ref No", "Withdrawal Amt", "Deposit Amt", "Closing Balance"]);
    expect(m).toMatchObject({ date: 0, description: 1, reference: 2, debit: 3, credit: 4, balance: 5, amount: -1 });
    const rows = mapBankRows([["01/04/2026", "Fee", "R1", "10.00", "", "990.00"], ["02/04/2026", "Payment INV-000001", "R2", "", "250.00", "1240.00"], ["bad", "x", "", "1", "", ""]], m);
    expect(rows.rows.map((r) => r.amount_minor)).toEqual([-1000, 25000]);
    expect(rows.errors).toEqual([{ row: 4, message: "Unrecognised date" }]);
  });

  it("CSV dedupe keys are stable and keep genuine same-day duplicates apart", () => {
    const r = { posted_at: "2026-04-01", description: "Coffee", amount_minor: -450, reference: null, balance_minor: null };
    const keys = bankLineKeys([r, r, { ...r, amount_minor: -500 }]);
    expect(new Set(keys).size).toBe(3);
    expect(bankLineKeys([r, r])).toEqual(keys.slice(0, 2));
  });
});

describe("matcher ranking", () => {
  const line = { amount_minor: 5000, posted_at: "2026-04-10", description: "STRIPE PAYOUT INV-000042", reference: null };
  it("needs the same amount within ±3 days and ranks references, then date distance", () => {
    const ranked = rankMatches(line, [
      { entry_id: "far", number: 1, entry_date: "2026-04-20", memo: "Payment on INV-000042", amount_minor: 5000 },
      { entry_id: "amount", number: 2, entry_date: "2026-04-10", memo: "Payment on INV-000099", amount_minor: 4999 },
      { entry_id: "near", number: 3, entry_date: "2026-04-11", memo: "Payment on INV-000077", amount_minor: 5000 },
      { entry_id: "ref", number: 4, entry_date: "2026-04-08", memo: "Payment on INV-000042 (stripe)", amount_minor: 5000 },
      { entry_id: "same", number: 5, entry_date: "2026-04-10", memo: "Expense", amount_minor: 5000 },
    ]);
    expect(ranked.map((r) => r.entry_id)).toEqual(["ref", "same", "near"]);
    expect(ranked[0].reasons.some((r) => r.startsWith("Reference"))).toBe(true);
    expect(ranked[0].score).toBeGreaterThanOrEqual(85);
  });
});

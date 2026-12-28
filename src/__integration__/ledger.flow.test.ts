/**
 * Built-in bookkeeping end-to-end: enable (chart seeded) → invoice sent → paid
 * (clearing) → expense → supplier bill + payment → partial refund →
 * processLedgerEvents (event cursor + sweep, idempotent) → trial balance zero,
 * receivable zero after payment, P&L numbers, tie-out → bank CSV import (dedupe
 * on re-import) → auto-match → reconcile (locked) → close period → manual post
 * into the closed period rejected, automatic posting moved to the next period.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, expectEvent, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

interface Account { id: string; code: string; system_key: string | null; subtype: string; type: string; balance_minor: number }
interface TB { rows: Array<{ code: string; balance_debit: number; balance_credit: number }>; total_debit: number; total_credit: number; balanced: boolean }
interface Pnl { totals: { income: number; cogs: number; expenses: number; net_profit: number } }
interface Line { id: string; amount_minor: number; match_status: string; locked: boolean; description: string | null }

const today = new Date().toISOString().slice(0, 10);
const periodKey = today.slice(0, 7);

describeDb("ledger flow", () => {
  let org: TestOrg;
  let accounts: Account[] = [];
  let invoiceNumber = "";
  let paymentId = "";
  let statementId = "";
  let csv = "";

  const acct = (key: string) => {
    const a = accounts.find((x) => x.system_key === key);
    if (!a) throw new Error(`no ${key} account`);
    return a;
  };
  async function drain() {
    const { processLedgerEvents } = await import("@/lib/ledger/posting");
    for (let i = 0; i < 5; i++) await processLedgerEvents(1000, { orgs: 50 });
  }
  async function loadAccounts() {
    const r = await import("@/app/api/ledger/accounts/route");
    accounts = (await api<{ accounts: Account[] }>(r.GET, "/api/ledger/accounts", { expect: 200 })).body.accounts;
  }
  async function balanceOf(key: string) {
    await loadAccounts();
    return acct(key).balance_minor;
  }
  async function trialBalance() {
    const r = await import("@/app/api/ledger/reports/trial-balance/route");
    return (await api<{ report: TB }>(r.GET, "/api/ledger/reports/trial-balance", { query: { as_of: "2099-12-31" }, expect: 200 })).body.report;
  }

  beforeAll(async () => {
    org = await createTestOrg("ledger");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("is off by default, 401 without a session, 403 for a viewer enabling it", async () => {
    const r = await import("@/app/api/ledger/settings/enable/route");
    const s = await api<{ settings: { enabled: boolean } }>(r.GET, "/api/ledger/settings/enable", { expect: 200 });
    expect(s.body.settings.enabled).toBe(false);
    setScope(null);
    await api(r.GET, "/api/ledger/settings/enable", { expect: 401 });
    setScope(org, { role: "viewer" });
    await api(r.POST, "/api/ledger/settings/enable", { json: { enabled: true }, expect: 403 });
    setScope(org);
    await api(r.POST, "/api/ledger/settings/enable", { json: { enabled: true, bogus: 1 }, expect: 400 });
  });

  it("enabling seeds the default chart of accounts (idempotent)", async () => {
    const r = await import("@/app/api/ledger/settings/enable/route");
    const on = await api<{ settings: { enabled: boolean; base_currency: string } }>(r.POST, "/api/ledger/settings/enable", { json: { enabled: true, base_currency: "USD" }, expect: 200 });
    expect(on.body.settings).toMatchObject({ enabled: true, base_currency: "USD" });
    await api(r.POST, "/api/ledger/settings/enable", { json: { enabled: true }, expect: 200 });
    await loadAccounts();
    expect(accounts.length).toBeGreaterThanOrEqual(30);
    expect(new Set(accounts.map((a) => a.code)).size).toBe(accounts.length);
    for (const k of ["bank", "clearing", "ar", "ap", "tax_payable", "revenue", "retained_earnings", "rounding", "fx_gain_loss"]) expect(acct(k)).toBeTruthy();
  });

  it("posts invoice → payment → expense → bill → refund through processLedgerEvents", async () => {
    const { createInvoice, sendInvoice, recordPayment } = await import("@/lib/money/invoices");
    const inv = await createInvoice(org.dataId, { currency: "USD", items: [{ description: "Design work", qty: 1, unit_minor: 10000, tax_rate_bp: 1000 }, { description: "Hosting", qty: 1, unit_minor: 5000, tax_rate_bp: 0 }] });
    invoiceNumber = inv.number;
    expect(inv.total_minor).toBe(16000);
    await sendInvoice(org.dataId, inv.id, { to: "client@example.test" });
    await drain();
    expect(await balanceOf("ar")).toBe(16000);
    const issue = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1 AND source_kind = 'invoice' AND source_id = $2`, [org.dataId, inv.id]);
    expect(Number(issue?.n)).toBe(1);
    await expectEvent(org.dataId, "ledger.entry_posted");

    await recordPayment({ invoiceId: inv.id, provider: "simulated", providerRef: `sim_${inv.id}`, amountMinor: 16000, currency: "USD" });
    paymentId = (await sqlOne<{ id: string }>(`SELECT id FROM invoice_payments WHERE invoice_id = $1`, [inv.id]))?.id ?? "";
    await drain();
    expect(await balanceOf("ar")).toBe(0);
    expect(acct("clearing").balance_minor).toBe(16000);

    const { createExpense } = await import("@/lib/finance/expenses");
    await createExpense(org.dataId, { category: "software", vendor: "CloudCo", description: "Office software", amount_minor: 3000, currency: "USD", tax_minor: 300, billable: false });

    const { createSupplier, SupplierInputSchema } = await import("@/lib/procurement/suppliers");
    const { createSupplierBill, recordBillPayment, SupplierBillInputSchema } = await import("@/lib/procurement/bills");
    const supplier = await createSupplier(org.dataId, SupplierInputSchema.parse({ name: "Advisor LLP", currency: "USD", payment_terms_days: 30 }));
    const bill = await createSupplierBill(org.dataId, SupplierBillInputSchema.parse({ supplier_id: supplier.id, currency: "USD", items: [{ description: "Consulting", qty: 1, unit_minor: 4000, tax_rate_bp: 0 }], status: "open" }));
    await recordBillPayment(org.dataId, bill.id, { amount_minor: 4000, method: "bank" });

    const { refundPayment } = await import("@/lib/money/credit-notes");
    await refundPayment(org.dataId, inv.id, { paymentId, amount_minor: 1500 });
    await drain();

    // The job-costing expense written by the bill payment is not double-posted.
    const kinds = await sql<{ source_kind: string; n: string }>(`SELECT source_kind, COUNT(*) AS n FROM journal_entries WHERE user_id = $1 GROUP BY source_kind`, [org.dataId]);
    const count = Object.fromEntries(kinds.map((k) => [k.source_kind, Number(k.n)]));
    expect(count).toMatchObject({ invoice: 1, payment: 1, expense: 1, bill: 1, bill_payment: 1, refund: 1 });
    expect(await balanceOf("ap")).toBe(0);
    expect(acct("ar").balance_minor).toBe(1500);
  });

  it("is idempotent: re-processing and a backfill add nothing", async () => {
    const before = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1`, [org.dataId]);
    await drain();
    const bf = await import("@/app/api/ledger/backfill/route");
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
      const r: { body: { result: { done: boolean; cursor: string | null; posted: number } } } = await api(bf.POST, "/api/ledger/backfill", { json: { from: today, cursor, limit: 2 }, expect: 200 });
      expect(r.body.result.posted).toBe(0);
      if (r.body.result.done) break;
      cursor = r.body.result.cursor;
    }
    const after = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM journal_entries WHERE user_id = $1`, [org.dataId]);
    expect(after?.n).toBe(before?.n);
  });

  it("trial balance sums to zero, P&L and balance sheet numbers, sub-ledgers tie out", async () => {
    const tb = await trialBalance();
    expect(tb.balanced).toBe(true);
    expect(tb.total_debit).toBe(tb.total_credit);
    const unbalanced = await sql<{ entry_id: string }>(
      `SELECT entry_id FROM journal_lines WHERE user_id = $1 GROUP BY entry_id HAVING SUM(debit_minor) <> SUM(credit_minor) OR SUM(base_debit_minor) <> SUM(base_credit_minor)`,
      [org.dataId]
    );
    expect(unbalanced).toEqual([]);

    const pnlRoute = await import("@/app/api/ledger/reports/pnl/route");
    const pnl = (await api<{ report: Pnl }>(pnlRoute.GET, "/api/ledger/reports/pnl", { query: { from: `${periodKey}-01`, to: today }, expect: 200 })).body.report;
    expect(pnl.totals.income).toBe(15000);
    expect(pnl.totals.expenses).toBe(7000);
    expect(pnl.totals.net_profit).toBe(8000);

    const bsRoute = await import("@/app/api/ledger/reports/balance-sheet/route");
    const bs = (await api<{ report: { balanced: boolean; retained_earnings_computed: number; total_assets: number } }>(bsRoute.GET, "/api/ledger/reports/balance-sheet", { query: { as_of: today }, expect: 200 })).body.report;
    expect(bs.balanced).toBe(true);
    expect(bs.retained_earnings_computed).toBe(8000);

    const tie = await import("@/app/api/ledger/reports/tie-out/route");
    const t = (await api<{ report: { ok: boolean; rows: Array<{ check: string; ok: boolean; ledger_minor: number }> } }>(tie.GET, "/api/ledger/reports/tie-out", { query: { from: `${periodKey}-01`, to: today }, expect: 200 })).body.report;
    expect(t.rows.filter((r) => !r.ok)).toEqual([]);
    expect(t.rows.find((r) => r.check === "tax")?.ledger_minor).toBe(1000);

    const csvRes = await api(pnlRoute.GET, "/api/ledger/reports/pnl", { query: { from: `${periodKey}-01`, to: today, format: "csv" }, expect: 200 });
    expect(csvRes.res.headers.get("content-type")).toContain("text/csv");
    const pdf = await api(bsRoute.GET, "/api/ledger/reports/balance-sheet", { query: { format: "pdf" }, expect: 200 });
    expect(pdf.res.headers.get("content-type")).toBe("application/pdf");

    const gl = await import("@/app/api/ledger/reports/general-ledger/route");
    const g = (await api<{ report: { closing_minor: number; lines: unknown[] } }>(gl.GET, "/api/ledger/reports/general-ledger", { query: { account: acct("ar").code, from: `${periodKey}-01`, to: today }, expect: 200 })).body.report;
    expect(g.closing_minor).toBe(1500);
    expect(g.lines.length).toBe(3);
  });

  it("imports a bank CSV (dedupes a re-import), auto-matches and reconciles", async () => {
    const bank = acct("bank");
    csv = [
      "Date,Description,Amount,Reference",
      `${today},SIMULATED PAYOUT ${invoiceNumber},160.00,P1`,
      `${today},CloudCo Office software,-33.00,C1`,
      `${today},Advisor LLP bill,-40.00,B1`,
      `${today},Refund ${invoiceNumber},-15.00,R1`,
      `${today},Bank fee,-2.50,F1`,
    ].join("\n");
    const st = await import("@/app/api/ledger/bank/statements/route");
    await api(st.POST, "/api/ledger/bank/statements", { json: { account_id: acct("ar").id, csv }, expect: 400 });
    const imp = await api<{ result: { statement: { id: string }; inserted: number; duplicates: number } }>(st.POST, "/api/ledger/bank/statements", { json: { account_id: bank.id, csv, filename: "april.csv", closing_minor: 6950 }, expect: 201 });
    expect(imp.body.result.inserted).toBe(5);
    statementId = imp.body.result.statement.id;
    const again = await api<{ result: { inserted: number; duplicates: number } }>(st.POST, "/api/ledger/bank/statements", { json: { account_id: bank.id, csv }, expect: 201 });
    expect(again.body.result).toMatchObject({ inserted: 0, duplicates: 5 });

    const lines = await import("@/app/api/ledger/bank/lines/route");
    const withSugg = await api<{ lines: Array<Line & { suggestions: Array<{ entry_id: string; score: number }> }> }>(lines.GET, "/api/ledger/bank/lines", { query: { statement_id: statementId, suggest: 1 }, expect: 200 });
    const payout = withSugg.body.lines.find((l) => l.amount_minor === 16000);
    expect(payout?.suggestions[0]?.score).toBeGreaterThanOrEqual(85);

    const one = await import("@/app/api/ledger/bank/statements/[id]/route");
    const am = await api<{ result: { matched: number }; summary: { counts: { matched: number; unmatched: number } } }>(one.POST, `/api/ledger/bank/statements/${statementId}`, { json: { action: "auto_match" }, params: { id: statementId }, expect: 200 });
    expect(am.body.result.matched).toBe(4);
    expect(am.body.summary.counts.unmatched).toBe(1);
    await expectEvent(org.dataId, "bank.line_matched");
    // Matching the gateway payout moved the money from clearing into the bank.
    expect(await balanceOf("clearing")).toBe(0);

    await api(one.POST, `/api/ledger/bank/statements/${statementId}`, { json: { action: "reconcile" }, params: { id: statementId }, expect: 409 });

    const fee = (await api<{ lines: Line[] }>(lines.GET, "/api/ledger/bank/lines", { query: { statement_id: statementId, status: "unmatched" }, expect: 200 })).body.lines[0];
    const cat = await import("@/app/api/ledger/bank/categorise/route");
    await api(cat.POST, "/api/ledger/bank/categorise", { json: { line_id: fee.id, account_id: acct("exp_fees").id, memo: "Monthly fee" }, expect: 201 });

    const sum = await api<{ summary: { difference_minor: number; can_reconcile: boolean; ledger_balance_minor: number } }>(one.GET, `/api/ledger/bank/statements/${statementId}`, { params: { id: statementId }, expect: 200 });
    expect(sum.body.summary).toMatchObject({ difference_minor: 0, can_reconcile: true, ledger_balance_minor: 6950 });
    await api(one.POST, `/api/ledger/bank/statements/${statementId}`, { json: { action: "reconcile" }, params: { id: statementId }, expect: 200 });
    const locked = await sql<{ locked: boolean }>(`SELECT locked FROM bank_lines WHERE user_id = $1 AND statement_id = $2`, [org.dataId, statementId]);
    expect(locked.every((l) => l.locked)).toBe(true);
    const un = await import("@/app/api/ledger/bank/unmatch/route");
    await api(un.POST, "/api/ledger/bank/unmatch", { json: { line_id: fee.id }, expect: 409 });
    expect((await trialBalance()).balanced).toBe(true);
  });

  it("manual journals: unbalanced 422, draft → post, reverse", async () => {
    const j = await import("@/app/api/ledger/journal/route");
    await api(j.POST, "/api/ledger/journal", { json: { entry_date: today, lines: [{ account_id: acct("bank").id, debit_minor: 100 }, { account_id: acct("equity").id, credit_minor: 90 }], post: true }, expect: 422 });
    const draft = await api<{ entry: { id: string; status: string } }>(j.POST, "/api/ledger/journal", { json: { entry_date: today, memo: "Owner top-up", lines: [{ account_id: acct("bank").id, debit_minor: 10000 }, { account_id: acct("equity").id, credit_minor: 10000 }] }, expect: 201 });
    expect(draft.body.entry.status).toBe("draft");
    const post = await import("@/app/api/ledger/journal/[id]/post/route");
    await api(post.POST, `/api/ledger/journal/${draft.body.entry.id}/post`, { params: { id: draft.body.entry.id }, expect: 200 });
    const rev = await import("@/app/api/ledger/journal/[id]/reverse/route");
    await api(rev.POST, `/api/ledger/journal/${draft.body.entry.id}/reverse`, { json: {}, params: { id: draft.body.entry.id }, expect: 201 });
    const st = await sqlOne<{ status: string }>(`SELECT status FROM journal_entries WHERE id = $1`, [draft.body.entry.id]);
    expect(st?.status).toBe("reversed");
    expect((await trialBalance()).balanced).toBe(true);
  });

  it("closes the period; manual posting is rejected and automatic posting moves to the next open period", async () => {
    const p = await import("@/app/api/ledger/periods/route");
    const cl = await api<{ checklist: { ready: boolean; items: Array<{ key: string; ok: boolean }> } }>(p.GET, "/api/ledger/periods", { query: { period: periodKey }, expect: 200 });
    expect(cl.body.checklist.items.find((i) => i.key === "unreconciled")?.ok).toBe(true);
    setScope(org, { role: "manager" });
    await api(p.POST, "/api/ledger/periods", { json: { period_key: periodKey, action: "close", force: true }, expect: 403 });
    setScope(org);
    await api(p.POST, "/api/ledger/periods", { json: { period_key: periodKey, action: "close", force: true }, expect: 200 });
    await expectEvent(org.dataId, "ledger.period_closed");

    const j = await import("@/app/api/ledger/journal/route");
    const rej = await api<{ error: string }>(j.POST, "/api/ledger/journal", { json: { entry_date: today, lines: [{ account_id: acct("bank").id, debit_minor: 100 }, { account_id: acct("equity").id, credit_minor: 100 }], post: true }, expect: 409 });
    expect(rej.body.error).toBe("period_closed");

    const { createExpense } = await import("@/lib/finance/expenses");
    const late = await createExpense(org.dataId, { category: "travel", amount_minor: 1200, currency: "USD", tax_minor: 0, billable: false });
    await drain();
    const moved = await sqlOne<{ entry_date: string | Date; period_key: string; memo: string }>(`SELECT entry_date, period_key, memo FROM journal_entries WHERE user_id = $1 AND source_kind = 'expense' AND source_id = $2`, [org.dataId, late.id]);
    expect(moved?.period_key).not.toBe(periodKey);
    expect(moved?.memo).toContain("is closed");
    expect((await trialBalance()).balanced).toBe(true);

    await api(p.POST, "/api/ledger/periods", { json: { period_key: periodKey, action: "reopen" }, expect: 200 });
  });

  it("v1 and agent tools read the same books", async () => {
    await import("@/lib/agents/tools/books");
    const { getTool } = await import("@/lib/agents/registry");
    const pnl = getTool("books.pnl");
    expect(pnl).toBeTruthy();
    const out = await pnl?.run({ userId: org.dataId, agentId: null, runId: "itest" } as Parameters<NonNullable<typeof pnl>["run"]>[0], { from: `${periodKey}-01`, to: today });
    expect(out?.ok).toBe(true);
    expect(getTool("books.post_journal")?.requiresApproval).toBe(true);
  });
});

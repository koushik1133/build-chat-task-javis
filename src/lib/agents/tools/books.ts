import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { accountsWithBalances, findAccount, getLedgerSettings } from "@/lib/ledger/accounts";
import { createManualEntry } from "@/lib/ledger/journal";
import { categoriseLine } from "@/lib/ledger/reconcile";
import { getBalanceSheet, getProfitAndLoss } from "@/lib/ledger/reports";
import { isYmd, toYmd } from "@/lib/ledger/types";
import { formatMoney } from "@/lib/money/items";
import { CalendarDate } from "@/lib/validation/calendar-date";

/** Bookkeeping tools (built-in general ledger). Scoped to ctx.userId (org data id). Write tools need approval. */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const actor = (ctx: { agentId: string | null; runId: string }) => (ctx.agentId ? `agent:${ctx.agentId}` : ctx.runId);

async function enabledOrFail(dataId: string): Promise<{ currency: string } | ToolResult> {
  const s = await getLedgerSettings(dataId);
  if (!s.enabled) return fail("Bookkeeping is not turned on for this workspace. Turn it on under Books.");
  return { currency: s.base_currency };
}
const isFail = (v: { currency: string } | ToolResult): v is ToolResult => "ok" in v;

/* ---------- books.pnl ---------- */
const PnlInput = z.object({ from: CalendarDate.optional(), to: CalendarDate.optional() });
registerTool<z.infer<typeof PnlInput>>({
  name: "books.pnl",
  module: "books",
  description: "Profit and loss from the built-in books for a date range (defaults to this month), compared with the previous period.",
  input: PnlInput,
  parameters: { type: "object", properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" } } },
  scope: "read",
  preview: (i) => `Profit and loss ${i.from ?? "this month"} to ${i.to ?? "today"}`,
  async run(ctx, input) {
    try {
      const on = await enabledOrFail(ctx.userId);
      if (isFail(on)) return on;
      const today = toYmd(new Date());
      const r = await getProfitAndLoss(ctx.userId, input.from ?? `${today.slice(0, 7)}-01`, input.to ?? today);
      const m = (n: number) => formatMoney(n, r.currency);
      return {
        ok: true,
        summary: `${r.from} to ${r.to}: income ${m(r.totals.income)}, expenses ${m(r.totals.cogs + r.totals.expenses)}, net profit ${m(r.totals.net_profit)} (previous period ${m(r.previous.net_profit)})`,
        data: { from: r.from, to: r.to, currency: r.currency, totals: r.totals, previous: r.previous, budget: r.budget, income: r.income.map((l) => ({ code: l.code, name: l.name, amount_minor: l.amount_minor })), expenses: [...r.cogs, ...r.expenses].map((l) => ({ code: l.code, name: l.name, amount_minor: l.amount_minor })) },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- books.balance_sheet ---------- */
const BsInput = z.object({ as_of: CalendarDate.optional() });
registerTool<z.infer<typeof BsInput>>({
  name: "books.balance_sheet",
  module: "books",
  description: "Balance sheet (assets, liabilities, equity incl. computed retained earnings) from the built-in books as of a date.",
  input: BsInput,
  parameters: { type: "object", properties: { as_of: { type: "string", description: "YYYY-MM-DD (default today)" } } },
  scope: "read",
  preview: (i) => `Balance sheet as of ${i.as_of ?? "today"}`,
  async run(ctx, input) {
    try {
      const on = await enabledOrFail(ctx.userId);
      if (isFail(on)) return on;
      const r = await getBalanceSheet(ctx.userId, input.as_of ?? toYmd(new Date()));
      const m = (n: number) => formatMoney(n, r.currency);
      return {
        ok: true,
        summary: `As of ${r.as_of}: assets ${m(r.total_assets)}, liabilities ${m(r.total_liabilities)}, equity ${m(r.total_equity)}${r.balanced ? "" : " (does not balance: check the books)"}`,
        data: { ...r },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- books.account_balance ---------- */
const BalInput = z.object({ account: z.string().min(1).max(120).describe("Account id, code or name"), as_of: CalendarDate.optional() });
registerTool<z.infer<typeof BalInput>>({
  name: "books.account_balance",
  module: "books",
  description: "Balance of one ledger account (by code, id or name), e.g. the bank account or accounts receivable.",
  input: BalInput,
  parameters: { type: "object", properties: { account: { type: "string", description: "Account code (e.g. 1000), id or name" }, as_of: { type: "string", description: "YYYY-MM-DD" } }, required: ["account"] },
  scope: "read",
  preview: (i) => `Balance of ${i.account}`,
  async run(ctx, input) {
    try {
      const on = await enabledOrFail(ctx.userId);
      if (isFail(on)) return on;
      const all = await accountsWithBalances(ctx.userId, { asOf: input.as_of && isYmd(input.as_of) ? input.as_of : null });
      const q = input.account.trim().toLowerCase();
      const acc = all.find((a) => a.id === input.account || a.code.toLowerCase() === q) ?? all.find((a) => a.name.toLowerCase() === q) ?? all.find((a) => a.name.toLowerCase().includes(q));
      if (!acc) return fail(`No account matches "${input.account}".`);
      const shown = acc.type === "asset" || acc.type === "expense" ? acc.balance_minor : -acc.balance_minor;
      return { ok: true, summary: `${acc.code} ${acc.name}: ${formatMoney(shown, on.currency)}`, data: { account_id: acc.id, code: acc.code, name: acc.name, type: acc.type, balance_minor: shown, currency: on.currency } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- books.categorise_bank_line ---------- */
const CatInput = z.object({
  line_id: z.string().min(1).max(100),
  account: z.string().min(1).max(100).describe("Account id or code that explains the money"),
  tax_rate_id: z.string().max(100).optional(),
  memo: z.string().max(500).optional(),
});
registerTool<z.infer<typeof CatInput>>({
  name: "books.categorise_bank_line",
  module: "books",
  description: "Explain an unmatched bank statement line by posting it to an account (e.g. bank fees to 6700), optionally tax-inclusive, and match it.",
  input: CatInput,
  parameters: {
    type: "object",
    properties: { line_id: { type: "string" }, account: { type: "string", description: "Account id or code" }, tax_rate_id: { type: "string", description: "Optional tax rate id (amount treated as tax-inclusive)" }, memo: { type: "string" } },
    required: ["line_id", "account"],
  },
  scope: "write",
  requiresApproval: true,
  preview: (i) => `Categorise bank line ${i.line_id} to ${i.account}`,
  async run(ctx, input) {
    try {
      const on = await enabledOrFail(ctx.userId);
      if (isFail(on)) return on;
      const acc = await findAccount(ctx.userId, input.account);
      if (!acc) return fail(`Account "${input.account}" not found.`);
      const r = await categoriseLine(ctx.userId, { line_id: input.line_id, account_id: acc.id, tax_rate_id: input.tax_rate_id ?? null, memo: input.memo ?? null }, actor(ctx));
      return { ok: true, summary: `Bank line posted to ${acc.code} ${acc.name} and matched.`, data: { line: r.line, entry_id: r.entry_id } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- books.post_journal ---------- */
const JournalInput = z.object({
  entry_date: CalendarDate,
  memo: z.string().max(1000).optional(),
  lines: z
    .array(z.object({ account: z.string().min(1).max(100), debit_minor: z.number().int().min(0).optional(), credit_minor: z.number().int().min(0).optional(), memo: z.string().max(500).optional() }))
    .min(2)
    .max(50),
});
registerTool<z.infer<typeof JournalInput>>({
  name: "books.post_journal",
  module: "books",
  description: "Post a balanced manual journal entry (debits must equal credits, amounts in minor units of the base currency). Rejected for closed periods.",
  input: JournalInput,
  parameters: {
    type: "object",
    properties: {
      entry_date: { type: "string", description: "YYYY-MM-DD" },
      memo: { type: "string" },
      lines: {
        type: "array",
        items: { type: "object", properties: { account: { type: "string", description: "Account id or code" }, debit_minor: { type: "integer" }, credit_minor: { type: "integer" }, memo: { type: "string" } }, required: ["account"] },
      },
    },
    required: ["entry_date", "lines"],
  },
  scope: "write",
  requiresApproval: true,
  preview: (i) => {
    const total = i.lines.reduce((a, l) => a + (l.debit_minor ?? 0), 0);
    return `Journal ${i.entry_date}: ${i.lines.length} lines, ${total} minor units${i.memo ? ` (${i.memo.slice(0, 60)})` : ""}`;
  },
  async run(ctx, input) {
    try {
      const on = await enabledOrFail(ctx.userId);
      if (isFail(on)) return on;
      const lines = [];
      for (const l of input.lines) {
        const acc = await findAccount(ctx.userId, l.account);
        if (!acc) return fail(`Account "${l.account}" not found.`);
        lines.push({ account_id: acc.id, debit_minor: l.debit_minor ?? 0, credit_minor: l.credit_minor ?? 0, memo: l.memo ?? null });
      }
      const entry = await createManualEntry(ctx.userId, { entry_date: input.entry_date, memo: input.memo ?? null, lines, post: true }, actor(ctx));
      return { ok: true, summary: `Posted journal #${entry.number} on ${entry.entry_date} for ${formatMoney(entry.total_minor ?? 0, entry.currency)}.`, data: { entry_id: entry.id, number: entry.number } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

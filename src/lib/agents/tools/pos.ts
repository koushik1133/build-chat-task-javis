import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { formatMoney } from "@/lib/money/items";
import { listRegisters, posAvailable } from "@/lib/pos/registers";
import { salesSummary, sessionDrawer } from "@/lib/pos/reports";
import { currentSession, getSessionRow } from "@/lib/pos/sessions";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";

/** Point-of-sale tools (read only). Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/* ---------- pos.sales_summary ---------- */
const SummaryInput = z.object({ days: z.number().int().min(1).max(366).optional(), from: z.string().max(40).optional(), to: z.string().max(40).optional(), register_id: z.string().max(100).optional(), timezone: z.string().max(60).optional() });
registerTool<z.infer<typeof SummaryInput>>({
  name: "pos.sales_summary",
  module: "pos",
  description: "In-store (point of sale) sales for a period: count, gross, tax, discounts, tips, refunds, net, average sale, and breakdowns by tender, cashier and hour of day. Defaults to today.",
  input: SummaryInput,
  parameters: {
    type: "object",
    properties: {
      days: { type: "integer", description: "Look back this many days (default: today only)" },
      from: { type: "string", description: "ISO start (overrides days)" },
      to: { type: "string", description: "ISO end (default now)" },
      register_id: { type: "string" },
      timezone: { type: "string", description: "IANA zone for the by-hour breakdown, e.g. Europe/London" },
    },
  },
  scope: "read",
  preview: (i) => `POS sales ${i.from ?? (i.days ? `last ${i.days} days` : "today")}`,
  async run(ctx, input) {
    try {
      if (!(await posAvailable())) return fail("Point of sale is not set up");
      const to = input.to ? new Date(input.to) : new Date();
      let from: Date;
      if (input.from) from = new Date(input.from);
      else if (input.days) from = new Date(to.getTime() - input.days * 86_400_000);
      else {
        from = new Date(to);
        from.setUTCHours(0, 0, 0, 0);
      }
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) return fail("Invalid date range");
      const s = await salesSummary(ctx.userId, { from, to, registerId: input.register_id ?? null, timezone: input.timezone ?? null });
      const cur = s.currency ?? (await getWorkspaceCurrency(ctx.userId));
      return { ok: true, summary: `${s.count} sale${s.count === 1 ? "" : "s"}, ${formatMoney(s.gross_minor, cur)} gross, ${formatMoney(s.net_minor, cur)} net of refunds`, data: s };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- pos.session_status ---------- */
const StatusInput = z.object({ register_id: z.string().max(100).optional() });
registerTool<z.infer<typeof StatusInput>>({
  name: "pos.session_status",
  module: "pos",
  description: "Which tills are open right now: per register, whether a cash session is open, since when, the opening float and the cash the drawer should hold.",
  input: StatusInput,
  parameters: { type: "object", properties: { register_id: { type: "string" } } },
  scope: "read",
  preview: () => "POS session status",
  async run(ctx, input) {
    try {
      if (!(await posAvailable())) return fail("Point of sale is not set up");
      const registers = (await listRegisters(ctx.userId)).filter((r) => !input.register_id || r.id === input.register_id);
      const out = [];
      for (const r of registers) {
        const s = await currentSession(ctx.userId, r.id);
        const row = s ? await getSessionRow(ctx.userId, s.id) : null;
        const drawer = row ? await sessionDrawer(ctx.userId, row) : null;
        out.push({ register_id: r.id, register: r.name, currency: r.currency, open: Boolean(s), session_id: s?.id ?? null, opened_at: s?.opened_at ?? null, opening_float_minor: s?.opening_float_minor ?? null, expected_cash_minor: drawer?.expected_cash_minor ?? null });
      }
      const open = out.filter((o) => o.open).length;
      return { ok: true, summary: `${open} of ${out.length} register${out.length === 1 ? "" : "s"} open`, data: { registers: out } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

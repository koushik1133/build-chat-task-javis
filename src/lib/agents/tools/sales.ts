import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { createDeal, getDeal, listDeals, moveDeal } from "@/lib/sales/deals";
import { forecastReport } from "@/lib/sales/forecast";
import { listPipelines } from "@/lib/sales/pipelines";
import { LOST_REASONS } from "@/lib/sales/types";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Sales tools. Reads are scoped to ctx.userId (org data id). Titles and contact
 * names can come from a public form, so reads are flagged untrusted. Creating
 * and moving deals always waits for a person.
 */

function fail(err: unknown): ToolResult {
  const m = err instanceof Error ? err.message : String(err);
  return { ok: false, summary: m, error: m };
}

/* ---------- sales.pipeline ---------- */
const PipelineInput = z.object({ pipeline_id: z.string().max(100).optional(), owner_user_id: z.string().max(100).optional() });
type PipelineInputT = z.infer<typeof PipelineInput>;

registerTool<PipelineInputT>({
  name: "sales.pipeline",
  module: "sales",
  description: "Open deals by pipeline and stage with counts, totals per currency, and the newest deals (id, title, contact, value, close date, next step). Read-only.",
  input: PipelineInput,
  parameters: { type: "object", properties: { pipeline_id: { type: "string", description: "Limit to one pipeline" }, owner_user_id: { type: "string", description: "Limit to one owner" } } },
  scope: "read",
  untrustedOutput: true,
  preview: () => "Sales pipeline",
  async run(ctx, input) {
    try {
      const pipelines = (await listPipelines(ctx.userId)).filter((p) => !input.pipeline_id || p.id === input.pipeline_id);
      const out = [];
      let total = 0;
      for (const p of pipelines) {
        const deals = await listDeals(ctx.userId, { pipeline_id: p.id, status: "open", owner_user_id: input.owner_user_id ?? null, limit: 500 });
        total += deals.length;
        out.push({
          id: p.id,
          name: p.name,
          stages: p.stages.map((s) => {
            const mine = deals.filter((d) => d.stage_id === s.id);
            const totals: Record<string, number> = {};
            for (const d of mine) totals[d.currency] = (totals[d.currency] ?? 0) + d.value_minor;
            return { id: s.id, name: s.name, kind: s.kind, probability: s.probability, deals: mine.length, total_minor: totals };
          }),
          deals: deals.slice(0, 25).map((d) => ({ id: d.id, title: d.title, contact: d.contact_name, stage: d.stage_name, value_minor: d.value_minor, currency: d.currency, expected_close: d.expected_close, next_step: d.next_step })),
        });
      }
      return { ok: true, summary: `${total} open deal${total === 1 ? "" : "s"} in ${out.length} pipeline${out.length === 1 ? "" : "s"}.`, data: { pipelines: out } };
    } catch (err) {
      return fail(err);
    }
  },
});

/* ---------- sales.forecast ---------- */
const ForecastInput = z.object({ pipeline_id: z.string().max(100).optional(), window_days: z.number().int().min(7).max(730).optional() });
type ForecastInputT = z.infer<typeof ForecastInput>;

registerTool<ForecastInputT>({
  name: "sales.forecast",
  module: "sales",
  description: "Weighted forecast of open deals by expected close month and owner, plus win rate and average days to win over a trailing window (default 90 days). Amounts are minor units per currency and are never added across currencies. Read-only.",
  input: ForecastInput,
  parameters: { type: "object", properties: { pipeline_id: { type: "string" }, window_days: { type: "integer", minimum: 7, maximum: 730 } } },
  scope: "read",
  preview: () => "Sales forecast",
  async run(ctx, input) {
    try {
      const r = await forecastReport(ctx.userId, { pipeline_id: input.pipeline_id ?? null, window_days: input.window_days });
      const names = new Map(r.members.map((m) => [m.user_id, m.label]));
      return {
        ok: true,
        summary: `${r.cells.reduce((n, c) => n + c.deals, 0)} open deals; win rate ${r.stats.win_rate_pct === null ? "not known yet" : `${r.stats.win_rate_pct}%`} over ${r.window_days} days.`,
        data: { forecast: r.cells.map((c) => ({ ...c, owner: c.owner_user_id ? names.get(c.owner_user_id) ?? null : null })), stats: r.stats, stage_days: r.stage_days },
      };
    } catch (err) {
      return fail(err);
    }
  },
});

/* ---------- sales.create_deal (approval) ---------- */
const CreateInput = z.object({
  title: z.string().trim().min(1).max(200),
  contact_id: z.string().max(100).optional(),
  value_minor: z.number().int().min(0).max(1_000_000_000_000).default(0),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  expected_close: CalendarDate.optional(),
  pipeline_id: z.string().max(100).optional(),
  stage_id: z.string().max(40).optional(),
  owner_user_id: z.string().max(100).optional(),
});
type CreateInputT = z.infer<typeof CreateInput>;

registerTool<CreateInputT>({
  name: "sales.create_deal",
  module: "sales",
  description: "Create a deal in a pipeline (default pipeline and first open stage when not given). Value is in minor units. Always requires human approval.",
  input: CreateInput,
  parameters: {
    type: "object",
    properties: {
      title: { type: "string" },
      contact_id: { type: "string" },
      value_minor: { type: "integer", description: "Value in minor units" },
      currency: { type: "string", description: "ISO 4217 code; workspace currency when omitted" },
      expected_close: { type: "string", description: "YYYY-MM-DD" },
      pipeline_id: { type: "string" },
      stage_id: { type: "string" },
      owner_user_id: { type: "string" },
    },
    required: ["title"],
  },
  scope: "write",
  risk: "high",
  requiresApproval: true,
  preview: (i) => `Create deal "${i.title}"${i.value_minor ? ` worth ${i.value_minor} minor units ${i.currency ?? ""}`.trimEnd() : ""}`,
  async run(ctx, input) {
    try {
      const d = await createDeal(ctx.userId, input, { actorId: null, source: "agent", sourceId: ctx.runId });
      return { ok: true, summary: `Deal "${d.title}" created in ${d.stage_name}.`, data: { deal_id: d.id, stage_id: d.stage_id } };
    } catch (err) {
      return fail(err);
    }
  },
});

/* ---------- sales.move_deal (approval) ---------- */
const MoveInput = z.object({ deal_id: z.string().min(1).max(100), stage_id: z.string().min(1).max(40), lost_reason: z.enum(LOST_REASONS).optional(), note: z.string().max(1000).optional() });
type MoveInputT = z.infer<typeof MoveInput>;

registerTool<MoveInputT>({
  name: "sales.move_deal",
  module: "sales",
  description: `Move a deal to another stage of its pipeline. Moving to the lost stage needs a reason (${LOST_REASONS.join(", ")}). Always requires human approval.`,
  input: MoveInput,
  parameters: {
    type: "object",
    properties: { deal_id: { type: "string" }, stage_id: { type: "string", description: "Stage id from sales.pipeline" }, lost_reason: { type: "string", enum: [...LOST_REASONS] }, note: { type: "string" } },
    required: ["deal_id", "stage_id"],
  },
  scope: "write",
  risk: "high",
  requiresApproval: true,
  preview: (i) => `Move deal ${i.deal_id} to "${i.stage_id}"${i.lost_reason ? ` (lost: ${i.lost_reason})` : ""}`,
  async run(ctx, input) {
    try {
      if (!(await getDeal(ctx.userId, input.deal_id))) return fail("Deal not found");
      const d = await moveDeal(ctx.userId, input.deal_id, { stage_id: input.stage_id, lost_reason: input.lost_reason ?? null, note: input.note ?? null }, null);
      return { ok: true, summary: `Deal "${d.title}" is now in ${d.stage_name} (${d.status}).`, data: { deal_id: d.id, stage_id: d.stage_id, status: d.status } };
    } catch (err) {
      return fail(err);
    }
  },
});

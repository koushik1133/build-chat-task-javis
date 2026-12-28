import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { listFeeds, syncFeedAccount } from "@/lib/bankfeeds/feeds";
import { LedgerError } from "@/lib/ledger/types";
import { staffIdForUser } from "@/lib/people/access";
import { whoIsIn } from "@/lib/timeclock/clock";
import { decideFix, listFixes } from "@/lib/timeclock/fixes";
import { WorkforceError } from "@/lib/workforce/staff";

/** Time clock and bank feed tools, scoped to ctx.userId (org data id). Writes need approval by a person. */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown): string => (err instanceof WorkforceError || err instanceof LedgerError || err instanceof Error ? err.message : String(err));

const Empty = z.object({});
registerTool<z.infer<typeof Empty>>({
  name: "workforce.on_the_clock",
  module: "workforce",
  description: "Who is clocked in right now, since when, who is on a break and who is past the longest shift.",
  input: Empty,
  parameters: { type: "object", properties: {} },
  scope: "read",
  preview: () => "Who is on the clock",
  async run(ctx) {
    try {
      const people = await whoIsIn(ctx.userId);
      const overdue = people.filter((p) => p.overdue);
      return { ok: true, summary: people.length === 0 ? "Nobody is clocked in." : `${people.length} clocked in: ${people.slice(0, 20).map((p) => p.name).join(", ")}${overdue.length ? `. Past the longest shift: ${overdue.map((p) => p.name).join(", ")}` : ""}`, data: { people: people.map(({ location, ...p }) => ({ ...p, location: location?.result ?? null })) } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

registerTool<z.infer<typeof Empty>>({
  name: "workforce.missed_punches",
  module: "workforce",
  description: "Missed punch requests that are waiting for a decision.",
  input: Empty,
  parameters: { type: "object", properties: {} },
  scope: "read",
  untrustedOutput: true,
  preview: () => "Pending missed punch requests",
  async run(ctx) {
    try {
      const fixes = await listFixes(ctx.userId, { status: "pending", limit: 50 });
      return { ok: true, summary: fixes.length === 0 ? "No missed punch requests are waiting." : `${fixes.length} waiting: ${fixes.slice(0, 10).map((f) => `${f.staff_name ?? f.staff_id} (${f.clock_in ?? f.current?.clock_in ?? "?"} to ${f.clock_out ?? f.current?.clock_out ?? "?"})`).join("; ")}`, data: { fixes } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

const DecideInput = z.object({ id: z.string().min(1).max(100), decision: z.enum(["approve", "reject"]), note: z.string().max(500).optional() });
registerTool<z.infer<typeof DecideInput>>({
  name: "workforce.decide_missed_punch",
  module: "workforce",
  description: "Approve or reject a missed punch request. Approving changes the hours payroll uses.",
  input: DecideInput,
  parameters: { type: "object", properties: { id: { type: "string" }, decision: { type: "string", enum: ["approve", "reject"] }, note: { type: "string" } }, required: ["id", "decision"] },
  scope: "write",
  requiresApproval: true,
  preview: (i) => `${i.decision === "approve" ? "Approve" : "Reject"} missed punch request ${i.id}`,
  async run(ctx, input) {
    try {
      // The rule against deciding your own request applies to the person who approved this action.
      const by = ctx.approvedBy ?? null;
      const staffId = by ? await staffIdForUser(ctx.userId, by) : null;
      const fix = await decideFix(ctx.userId, input.id, input.decision, { userId: by ?? (ctx.agentId ? `agent:${ctx.agentId}` : ctx.runId), role: "agent", staffId }, input.note);
      return { ok: true, summary: `Request from ${fix.staff_name ?? fix.staff_id} ${fix.status}.`, data: { fix } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

registerTool<z.infer<typeof Empty>>({
  name: "books.bank_feeds",
  module: "books",
  description: "Connected banks, which ledger account each feeds and when it was last updated.",
  input: Empty,
  parameters: { type: "object", properties: {} },
  scope: "read",
  preview: () => "Bank feed status",
  async run(ctx) {
    try {
      const feeds = (await listFeeds(ctx.userId)).filter((f) => f.status !== "disconnected");
      return { ok: true, summary: feeds.length === 0 ? "No bank is connected." : feeds.map((f) => `${f.institution_name}: ${f.status}, ${f.accounts.filter((a) => a.status === "active").length} account(s) feeding the books`).join("; "), data: { feeds } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

const SyncInput = z.object({ account_id: z.string().min(1).max(100).describe("Bank feed account id") });
registerTool<z.infer<typeof SyncInput>>({
  name: "books.sync_bank_feed",
  module: "books",
  description: "Fetch new bank lines for a connected account and match the clear ones.",
  input: SyncInput,
  parameters: { type: "object", properties: { account_id: { type: "string", description: "Bank feed account id" } }, required: ["account_id"] },
  scope: "write",
  requiresApproval: true,
  preview: (i) => `Update bank feed ${i.account_id}`,
  async run(ctx, input) {
    try {
      const r = await syncFeedAccount(ctx.userId, input.account_id, { actor: ctx.agentId ? `agent:${ctx.agentId}` : ctx.runId });
      if (r.status !== "synced") return fail(r.error ?? `Feed is ${r.status}`);
      return { ok: true, summary: `${r.inserted} new line(s), ${r.duplicates} already imported, ${r.matched} matched.`, data: { ...r } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

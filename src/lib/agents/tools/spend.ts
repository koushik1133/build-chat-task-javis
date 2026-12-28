import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { assertMayApproveClaim } from "@/lib/spend/agent-approval";
import { minorWithCode } from "@/lib/money/minor";
import { SpendError } from "@/lib/spend/errors";
import { getPolicy } from "@/lib/spend/people";
import { dupKey, evaluateClaim } from "@/lib/spend/pure";
import { decideClaim, evaluateClaimItems, getClaim, listClaims, listItems } from "@/lib/spend/store";
import { CLAIM_STATUSES } from "@/lib/spend/types";

/** Employee spend tools: list claims (read), policy check (read), approve/reject a claim step (write, approval-gated). ctx.userId = org data id. */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const money = minorWithCode;

/* ---------- spend.my_claims ---------- */
const ClaimsInput = z.object({
  status: z.enum(CLAIM_STATUSES).optional(),
  staff_id: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
type ClaimsInputT = z.infer<typeof ClaimsInput>;

registerTool<ClaimsInputT>({
  name: "spend.my_claims",
  module: "spend",
  description: "List employee expense claims with totals, status, current approval step and how many lines the policy flagged. Filter by status (draft|submitted|approved|rejected|paid) or a staff profile id.",
  input: ClaimsInput,
  parameters: {
    type: "object",
    properties: {
      status: { type: "string", enum: [...CLAIM_STATUSES], description: "Only claims in this status" },
      staff_id: { type: "string", description: "Only this staff member's claims" },
      limit: { type: "number", description: "Max claims (1–50, default 20)" },
    },
  },
  scope: "read",
  preview: (i) => `Expense claims${i.status ? ` (${i.status})` : ""}${i.staff_id ? ` for ${i.staff_id}` : ""}`,
  async run(ctx, input) {
    try {
      const claims = await listClaims(ctx.userId, { status: input.status ?? null, staffId: input.staff_id ?? null, limit: input.limit ?? 20 });
      const rows = claims.map((c) => ({ id: c.id, title: c.title, staff: c.staff_name, status: c.status, stage: c.approval_stage, total: money(c.total_minor, c.currency), reimbursable: money(c.reimbursable_minor, c.currency), items: c.item_count, flagged: c.flag_count }));
      return { ok: true, summary: claims.length === 0 ? "No expense claims match." : `${claims.length} claim${claims.length === 1 ? "" : "s"}: ${rows.slice(0, 5).map((r) => `${r.title} (${r.status}, ${r.total})`).join("; ")}`, data: { claims: rows } };
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  },
});

/* ---------- spend.policy_check ---------- */
const CheckInput = z.object({
  claim_id: z.string().max(100).optional().describe("Check every line of an existing claim"),
  category: z.string().max(40).optional(),
  amount_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
  spent_on: z.string().max(10).optional(),
  merchant: z.string().max(200).optional(),
  has_receipt: z.boolean().optional(),
});
type CheckInputT = z.infer<typeof CheckInput>;

registerTool<CheckInputT>({
  name: "spend.policy_check",
  module: "spend",
  description: "Check expenses against the org's expense policy: per-claim/day/month limits, missing receipts, weekend spend, duplicates and disallowed categories. Pass claim_id for a whole claim, or category + amount_minor + spent_on for a hypothetical line.",
  input: CheckInput,
  parameters: {
    type: "object",
    properties: {
      claim_id: { type: "string", description: "Existing claim to check" },
      category: { type: "string", description: "Category key for a hypothetical line" },
      amount_minor: { type: "number", description: "Amount in minor units (claim currency)" },
      spent_on: { type: "string", description: "YYYY-MM-DD" },
      merchant: { type: "string" },
      has_receipt: { type: "boolean" },
    },
  },
  scope: "read",
  preview: (i) => (i.claim_id ? `Policy check claim ${i.claim_id}` : `Policy check ${i.category ?? "?"} ${i.amount_minor ?? 0}`),
  async run(ctx, input) {
    try {
      const policy = (await getPolicy(ctx.userId)).config;
      if (input.claim_id) {
        const claim = await getClaim(ctx.userId, input.claim_id);
        if (!claim) return fail("Claim not found");
        const items = await listItems(ctx.userId, claim.id);
        const findings = await evaluateClaimItems(ctx.userId, claim, items, policy);
        const flagged = items.filter((i) => (findings.get(i.id) ?? []).length > 0).map((i) => ({ item_id: i.id, merchant: i.merchant, amount: money(i.amount_minor, claim.currency), violations: findings.get(i.id) }));
        return { ok: true, summary: flagged.length === 0 ? `Claim "${claim.title}" is within policy.` : `${flagged.length} of ${items.length} lines flagged: ${flagged.slice(0, 5).map((f) => `${f.merchant ?? f.item_id} (${(f.violations ?? []).map((v) => v.code).join(", ")})`).join("; ")}`, data: { flagged } };
      }
      if (!input.category || input.amount_minor === undefined || !input.spent_on) return fail("Pass claim_id, or category + amount_minor + spent_on");
      const v = evaluateClaim(policy, [{ id: "hypothetical", kind: "expense", category: input.category, spent_on: input.spent_on, amount_minor: input.amount_minor, receipt_attachment_id: input.has_receipt ? "yes" : null, dup_key: dupKey("expense", input.merchant ?? null, input.amount_minor, policy.currency, input.spent_on), status: "pending" }]).get("hypothetical") ?? [];
      return { ok: true, summary: v.length === 0 ? "Within policy." : v.map((x) => x.message).join(" "), data: { violations: v, currency: policy.currency } };
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  },
});

/* ---------- spend.approve ---------- */
const ApproveInput = z.object({
  claim_id: z.string().min(1).max(100),
  decision: z.enum(["approve", "reject"]),
  comment: z.string().max(2000).optional(),
  rejected_items: z.array(z.object({ id: z.string().min(1).max(100), reason: z.string().min(1).max(500) })).max(200).optional(),
});
type ApproveInputT = z.infer<typeof ApproveInput>;

registerTool<ApproveInputT>({
  name: "spend.approve",
  module: "spend",
  description: "Decide the current approval step of a submitted expense claim: approve (optionally rejecting some lines with reasons) or reject it. The final approval posts finance expenses. Always goes through a human approval first; the person who approves it must be an approver for the claim and not its claimant.",
  input: ApproveInput,
  parameters: {
    type: "object",
    properties: {
      claim_id: { type: "string" },
      decision: { type: "string", enum: ["approve", "reject"] },
      comment: { type: "string" },
      rejected_items: { type: "array", items: { type: "object", properties: { id: { type: "string" }, reason: { type: "string" } }, required: ["id", "reason"] }, description: "Lines to reject on a partial approval" },
    },
    required: ["claim_id", "decision"],
  },
  scope: "write",
  requiresApproval: true,
  preview: (i) => `${i.decision === "approve" ? "Approve" : "Reject"} expense claim ${i.claim_id}${i.rejected_items?.length ? ` (rejecting ${i.rejected_items.length} line${i.rejected_items.length === 1 ? "" : "s"})` : ""}`,
  async run(ctx, input) {
    try {
      const out = await decideClaim(
        ctx.userId,
        input.claim_id,
        { decision: input.decision, comment: input.comment ?? null, rejected_items: input.rejected_items ?? [] },
        await assertMayApproveClaim(ctx.userId, input.claim_id, ctx.approvedBy)
      );
      return { ok: true, summary: `Claim "${out.claim.title}" ${out.result}${out.expenses_created ? `; ${out.expenses_created} expense${out.expenses_created === 1 ? "" : "s"} posted` : ""}.`, data: { result: out.result, approved_minor: out.claim.approved_minor, currency: out.claim.currency } };
    } catch (err) {
      return fail(err instanceof SpendError || err instanceof Error ? err.message : String(err));
    }
  },
});

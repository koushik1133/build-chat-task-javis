import { principalFromScope } from "@/lib/agents/principal";
import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { AgentNotFoundError, getRun, loadAgent, retryTriggerKind, startRun } from "@/lib/agents/runner";
import { assertAiRate } from "@/lib/llm/limits";
import { llmErrorResponse } from "@/lib/llm-response";
import { authorsForRun, mergeAuthors } from "@/lib/agents/authority";

export const runtime = "nodejs";

/** POST /api/agents/runs/:runId/retry — queue a fresh run with the same prompt. */
export async function POST(_req: Request, ctx: { params: Promise<{ runId: string }> }) {
  let scope;
  try { scope = await requireScope({ area: "agents", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }
  const { runId } = await ctx.params;

  const run = await getRun(runId, scope.dataId);
  if (!run) return NextResponse.json({ error: "not found" }, { status: 404 });

  try {
    await assertAiRate(scope.dataId);
    // Who the original run answered to still counts: its prompt came from them.
    const agent = await loadAgent(scope.dataId, run.agent_id);
    if (!agent) throw new AgentNotFoundError(run.agent_id);
    const authors = mergeAuthors(await authorsForRun(run, agent), [scope.userId]);
    const newRunId = await startRun(scope.dataId, run.agent_id, {
      prompt: run.prompt,
      // Keep the original trigger kind so a retried webhook/event/inbound run stays tainted (action firewall).
      triggerKind: retryTriggerKind(run.trigger_kind),
      triggerRef: run.id,
      automationId: run.automation_id,
      principal: principalFromScope(scope),
      authors,
      workflowName: run.workflow_name ? `${run.workflow_name} (retry)` : "Retry",
    });
    return NextResponse.json({ runId: newRunId, retryOf: run.id }, { status: 202 });
  } catch (err) {
    const refused = llmErrorResponse(err);
    if (refused) return refused;
    if (err instanceof AgentNotFoundError) return NextResponse.json({ error: "agent no longer exists" }, { status: 404 });
    console.error("[agents/runs/retry] failed:", err);
    return NextResponse.json({ error: "failed to queue retry" }, { status: 500 });
  }
}

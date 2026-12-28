import { NextRequest } from "next/server";
import { query, queryOne } from "@/lib/dsql";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { principalFromScope } from "@/lib/agents/principal";
import { agentAuthors, authorsOf, mergeAuthors } from "@/lib/agents/authority";
import { assertAiRate, LlmRateLimitedError } from "@/lib/llm/limits";
import { llmErrorResponse } from "@/lib/llm-response";
import { runAgentJob } from "@/lib/agent-runner";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    let scope;
    try {
      scope = await requireScope({ area: "agents", edit: true });
    } catch (err) {
      return scopeErrorResponse(err) ?? new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }

    const { id } = await params;
    const rawBody = await req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object") return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    const { input } = rawBody;

    const swarm = await queryOne<{ nodes: string; edited_by?: string | null }>(
      `SELECT * FROM agent_swarms WHERE id = $1 AND user_id = $2`,
      [id, scope.dataId]
    );

    if (!swarm) {
      return new Response(JSON.stringify({ error: "That agent team could not be found." }), { status: 404 });
    }

    await assertAiRate(scope.dataId);

    let nodes = [];
    try {
      nodes = JSON.parse(swarm.nodes);
    } catch {}

    // Sort by order
    nodes.sort((a: { order: number }, b: { order: number }) => a.order - b.order);

    // Each step is handed the previous step's output, so every step answers to everyone behind the whole swarm.
    let authors = mergeAuthors(authorsOf(swarm), [scope.userId]);
    for (const node of nodes as Array<{ agentId?: string }>) {
      authors = mergeAuthors(authors, await agentAuthors(scope.dataId, String(node.agentId ?? "")));
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const runId = crypto.randomUUID();
        try {
          let currentContext = input || "";

          // Create swarm run record
          await queryOne(
            `INSERT INTO agent_swarm_runs (id, swarm_id, user_id, status, started_at) VALUES ($1, $2, $3, 'running', NOW()) RETURNING id`,
            [runId, id, scope.dataId]
          );

          for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            
            // Get agent
            const agent = await queryOne<{ id: string; name: string; template_id: string }>(
              `SELECT id, name, template_id FROM agents WHERE id = $1 AND user_id = $2`,
              [node.agentId, scope.dataId]
            );

            if (!agent) {
              throw new Error(`Agent not found for node ${i}`);
            }

            // Every agent in the team is an AI call of its own; the first was counted before the stream opened.
            if (i > 0) await assertAiRate(scope.dataId);

            const startTime = Date.now();
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'step_start', agentName: agent.name, order: node.order })}\n\n`));

            // Run agent
            const customPrompt = node.customPrompt ? `\n\nAdditional Instructions: ${node.customPrompt}` : "";
            const taskPrompt = `Previous context / input: ${currentContext}${customPrompt}`;
            
            const result = await runAgentJob(
              scope.dataId,
              agent.id,
              {
                prompt: taskPrompt,
                workflowName: 'swarm',
                principal: principalFromScope(scope),
                authors
              }
            );

            if (!result) {
              throw new Error(`Agent ${agent.name} returned null`);
            }

            const durationMs = Date.now() - startTime;
            currentContext = result.output; // pass output to next agent

            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'step_done', agentName: agent.name, output: result.output, duration_ms: durationMs })}\n\n`));
          }

          // Complete
          await queryOne(
            `UPDATE agent_swarm_runs SET status = 'completed', completed_at = NOW(), final_output = $1 WHERE id = $2 RETURNING id`,
            [currentContext, runId]
          );

          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'complete', totalSteps: nodes.length, summary: currentContext })}\n\n`));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        } catch (err: unknown) {
          const e = err as Error;
          console.error("Swarm node execution error:", e);
          await query(`UPDATE agent_swarm_runs SET status = 'failed', completed_at = NOW() WHERE id = $1 AND user_id = $2`, [runId, scope.dataId])
            .catch((dbErr) => console.error("Swarm run could not be marked failed:", dbErr));
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', error: e instanceof LlmRateLimitedError ? e.message : 'The team could not finish.' })}\n\n`));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        } finally {
          controller.close();
        }
      }
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (err) {
    const refused = llmErrorResponse(err);
    if (refused) return refused;
    console.error("Swarm Run Error:", err);
    return new Response(JSON.stringify({ error: "Internal Server Error" }), { status: 500 });
  }
}

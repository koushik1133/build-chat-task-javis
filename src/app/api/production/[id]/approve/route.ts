import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { nextColumn, shouldFireAutomations } from "@/lib/production-board";
import {
  getUserBoardColumns,
  logProductionActivity,
  fireKanbanAutomations,
} from "@/lib/production-server";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  let scope;
  try { scope = await requireScope({ area: "production", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const { id } = await ctx.params;
  const cols = await getUserBoardColumns(scope.dataId);

  const task = await queryOne<{
    id: string; title: string; status: string; automation: string | null;
  }>(
    "SELECT id, title, status, automation FROM production_tasks WHERE id = $1 AND user_id = $2",
    [id, scope.dataId]
  ).catch(() => null);

  if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });

  const current = cols.find(c => c.id === task.status);
  if (!current?.hitl) {
    return NextResponse.json({ error: "This card is not waiting for approval." }, { status: 400 });
  }

  const next = nextColumn(cols, task.status);
  if (!next) {
    return NextResponse.json({ error: "There is no column to move this card to after approval. Add one first." }, { status: 400 });
  }

  const updated = await queryOne(
    `UPDATE production_tasks SET status = $1, approved_at = NOW() WHERE id = $2 AND user_id = $3 RETURNING *`,
    [next.id, id, scope.dataId]
  ).catch(() => null);

  if (!updated) return NextResponse.json({ error: "update failed" }, { status: 500 });

  await logProductionActivity(scope.dataId, id, "approved", {
    from: current.label,
    to: next.label,
    from_id: current.id,
    to_id: next.id,
  });

  // Mirror the decision into the unified approvals inbox (history only).
  await query(
    `INSERT INTO approvals (id, user_id, run_id, agent_id, tool_name, input, preview, status, decided_by, decided_at)
     VALUES ($1, $2, NULL, NULL, 'production.card', $3, $4, 'approved', $2, NOW())`,
    [randomUUID(), scope.dataId, JSON.stringify({ card_id: id, from: current.id, to: next.id }), task.title]
  ).catch((err) => console.error("[production] approvals mirror failed", err));
  void emitEvent(scope.dataId, {
    type: "production.card.approved",
    entity: "production_task",
    entityId: id,
    data: { from: current.id, to: next.id, title: task.title },
  });

  let fired: { id: string; name: string; action: string }[] = [];
  if (
    task.automation &&
    shouldFireAutomations(cols, current.id, next.id, true)
  ) {
    fired = await fireKanbanAutomations(scope.dataId, task.automation, {
      task_title: task.title,
      from_column: current.label,
      to_column: next.label,
      via_approval: true,
    });
  }

  return NextResponse.json({ task: updated, fired, next_column: next.label });
}

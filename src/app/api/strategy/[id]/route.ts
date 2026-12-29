import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { query, queryOne } from "@/lib/dsql";
import { parseProductionTasks } from "@/lib/strategy";
import { editStrategyResponse, strategyNotFound } from "@/lib/strategy-edit";
import { isUuid } from "@/lib/uuid";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  let scope;
  try { scope = await requireScope({ area: "knowledge", edit: false }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const { id } = await ctx.params;
  const proposal = await queryOne(
    "SELECT * FROM strategies WHERE id = $1 AND user_id = $2",
    [id, scope.dataId]
  ).catch(() => null);

  if (!proposal) return NextResponse.json({ error: "not found" }, { status: 404 });

  const tasks = parseProductionTasks((proposal as { content: string }).content);
  return NextResponse.json({ proposal, suggested_tasks: tasks });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  let scope;
  try { scope = await requireScope({ area: "knowledge", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const { id } = await ctx.params;
  const rawBody = await req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  return editStrategyResponse(scope.dataId, id, rawBody);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  let scope;
  try { scope = await requireScope({ area: "knowledge", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const { id } = await ctx.params;
  if (!isUuid(id)) return strategyNotFound();
  await query("DELETE FROM strategy_versions WHERE strategy_id = $1 AND user_id = $2", [id, scope.dataId]).catch(() => {});
  await query("DELETE FROM strategies WHERE id = $1 AND user_id = $2", [id, scope.dataId]);
  return NextResponse.json({ ok: true });
}

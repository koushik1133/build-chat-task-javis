import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { runQueued } from "@/lib/automations/engine";
import { definitionOf, getAutomation, getRun, requeueRun, toRunDTO } from "@/lib/automations/store";
import { BOOKS_FORBIDDEN, booksBlocked, hideBooksRuns } from "@/lib/automations/books-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ runId: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  let scope;
  try {
    scope = await requireScope({ area: "agents", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { runId } = await ctx.params;
  const run = await getRun(scope.dataId, runId).catch(() => null);
  if (!run) return NextResponse.json({ error: "not found" }, { status: 404 });
  const dto = toRunDTO(run);
  return NextResponse.json({ run: scope.can("books") ? dto : (await hideBooksRuns(scope.dataId, [dto]))[0] });
}

/** POST: retry a finished run from the first step (same context). */
export async function POST(_req: Request, ctx: Ctx) {
  let scope;
  try {
    scope = await requireScope({ area: "agents", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { runId } = await ctx.params;
  const existing = await getRun(scope.dataId, runId).catch(() => null);
  if (!existing) return NextResponse.json({ error: "not found" }, { status: 404 });
  const automation = await getAutomation(scope.dataId, existing.automation_id).catch(() => null);
  if (automation && (await booksBlocked(scope.dataId, definitionOf(automation).steps, scope.can))) return NextResponse.json(BOOKS_FORBIDDEN, { status: 403 });
  const requeued = await requeueRun(scope.dataId, runId, [scope.userId]).catch(() => null);
  if (!requeued) return NextResponse.json({ error: `run is ${existing.status}; only finished runs can be retried` }, { status: 409 });
  await runQueued(20).catch((err) => console.error("[automations] retry tick failed:", err));
  const run = await getRun(scope.dataId, runId).catch(() => null);
  const dto = toRunDTO(run ?? requeued);
  return NextResponse.json({ run: scope.can("books") ? dto : (await hideBooksRuns(scope.dataId, [dto]))[0] });
}

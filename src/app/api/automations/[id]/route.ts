import { NextResponse } from "next/server";
import { planGate } from "@/lib/plans/http";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { AutomationDefinitionSchema, AutomationPatchSchema } from "@/lib/automations/schema";
import { definitionOf, deleteAutomation, getAutomation, redactAutomationSecrets, restoreRedactedSecrets, saveAutomation, toAutomationDTO } from "@/lib/automations/store";
import { recordAudit } from "@/lib/audit";
import { BOOKS_FORBIDDEN, booksBlocked } from "@/lib/automations/books-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  let scope;
  try {
    scope = await requireScope({ area: "agents", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const row = await getAutomation(scope.dataId, id).catch(() => null);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  const dto = toAutomationDTO(row);
  return NextResponse.json({ automation: scope.can("agents", true) ? dto : redactAutomationSecrets(dto) });
}

/** PATCH: partial update of the v2 definition (legacy rows are converted and persisted on first save). Accepts legacy `{status}` too. */
export async function PATCH(req: Request, ctx: Ctx) {
  let scope;
  try {
    scope = await requireScope({ area: "agents", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const raw = await req.json().catch(() => null);
  if (!raw || typeof raw !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  const body = { ...(raw as Record<string, unknown>) };
  if (typeof body.status === "string") {
    body.enabled = body.status === "active";
    delete body.status;
  }
  const patch = AutomationPatchSchema.safeParse(body);
  if (!patch.success) return NextResponse.json({ error: "Invalid patch", details: patch.error.flatten() }, { status: 400 });
  if (patch.data.enabled === true) {
    const gate = await planGate(scope, { feature: "automations_v2" });
    if (gate) return gate;
  }
  const row = await getAutomation(scope.dataId, id).catch(() => null);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  const current = definitionOf(row);
  // The editor round-trips the redacted DTO; a placeholder token/secret means "leave it as it is".
  const data = restoreRedactedSecrets(patch.data, current);
  const merged = AutomationDefinitionSchema.safeParse({
    name: current.name,
    description: current.description ?? null,
    trigger_type: current.trigger_type,
    trigger_config: current.trigger_config,
    conditions: current.conditions,
    steps: current.steps,
    autonomy: current.autonomy,
    enabled: current.enabled,
    ...data,
  });
  if (!merged.success) return NextResponse.json({ error: "Invalid automation", details: merged.error.flatten() }, { status: 400 });
  // Anyone who may edit automations can switch one off; anything else needs the access its steps use.
  const onlySwitchesOff = Object.keys(patch.data).length === 1 && patch.data.enabled === false;
  if (!onlySwitchesOff && ((await booksBlocked(scope.dataId, current.steps, scope.can)) || (await booksBlocked(scope.dataId, merged.data.steps, scope.can)))) {
    return NextResponse.json(BOOKS_FORBIDDEN, { status: 403 });
  }
  // Changing what it does takes it over: it then runs with this person's access. Renaming or pausing does not.
  const rewrites = ["trigger_type", "trigger_config", "conditions", "steps", "autonomy"].some((k) => k in patch.data);
  const saved = await saveAutomation(scope.dataId, id, merged.data, rewrites ? { authors: [scope.userId] } : {});
  if (!saved) return NextResponse.json({ error: "not found" }, { status: 404 });
  void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "automation.updated", entity: "automation", entityId: id, after: { enabled: merged.data.enabled, version: saved.version } }).catch(() => undefined);
  return NextResponse.json({ automation: toAutomationDTO(saved), ok: true });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  let scope;
  try {
    scope = await requireScope({ area: "agents", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const ok = await deleteAutomation(scope.dataId, id).catch(() => false);
  if (!ok) return NextResponse.json({ error: "not found" }, { status: 404 });
  void recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "automation.deleted", entity: "automation", entityId: id }).catch(() => undefined);
  return NextResponse.json({ ok: true });
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { rateLimitAsync } from "@/lib/request-limits";
import { BUSINESS_TYPE_IDS, BUSINESS_TYPE_LIST } from "@/lib/business-type";
import { getWorkspaceBusinessType, setWorkspaceBusinessType } from "@/lib/business-type/store";

export const dynamic = "force-dynamic";

/** GET /api/business-type — the workspace's business type (or null) and the types to choose from. Any signed-in member. */
export async function GET() {
  let scope;
  try {
    scope = await requireScope({});
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const current = await getWorkspaceBusinessType(scope.dataId).catch(() => null);
  return NextResponse.json({ current, canEdit: scope.can("settings", true), types: BUSINESS_TYPE_LIST.map((t) => ({ id: t.id, label: t.label, blurb: t.blurb, pack: t.pack, modules: t.modules, defaults: t.defaults })) });
}

const Body = z.object({ type: z.enum(BUSINESS_TYPE_IDS) }).strict();

/** PUT /api/business-type {type} — choose what kind of business this is. Settings access, like the rest of setup. */
export async function PUT(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "settings", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await rateLimitAsync(`business-type:${scope.dataId}`, 30, 60 * 60 * 1000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });

  const before = await getWorkspaceBusinessType(scope.dataId).catch(() => null);
  const saved = await setWorkspaceBusinessType(scope.dataId, parsed.data.type);
  if (!saved) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  if (before !== saved.type) void recordAudit(scope, { action: "update", entity: "workspace", entityId: scope.dataId, before: { business_type: before }, after: { business_type: saved.type }, req });
  return NextResponse.json({ current: saved.type, defaults: saved.defaults });
}

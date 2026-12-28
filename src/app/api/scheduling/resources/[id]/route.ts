import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { ResourcePatchSchema, getResource, resourceSchedule, updateResource } from "@/lib/scheduling/resources";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/scheduling/resources/[id]?from=&to= — resource + its allocations. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const resource = await getResource(scope.dataId, await paramId(ctx));
    if (!resource) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const sp = req.nextUrl.searchParams;
    const from = sp.get("from") ? new Date(sp.get("from") as string) : new Date();
    const to = sp.get("to") ? new Date(sp.get("to") as string) : new Date(from.getTime() + 14 * 86_400_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
    return NextResponse.json({ resource, allocations: await resourceSchedule(scope.dataId, resource.id, from, to) });
  } catch (err) {
    return schedulingError(err, "scheduling.resource.GET");
  }
}

/** PATCH /api/scheduling/resources/[id] */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, ResourcePatchSchema);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const resource = await updateResource(scope.dataId, id, body.data);
    void recordAudit(scope, { action: "resource.updated", entity: "resource", entityId: id, after: body.data, req });
    return NextResponse.json({ resource });
  } catch (err) {
    return schedulingError(err, "scheduling.resource.PATCH");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { decodeCursor } from "@/lib/public-api/pagination";
import { nextCursor, schedulingError } from "@/lib/scheduling/http";
import { RESOURCE_KINDS, type ResourceKind } from "@/lib/scheduling/pure";
import { ResourceInputSchema, createResource, listResources } from "@/lib/scheduling/resources";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scheduling/resources?kind=&inactive=1&cursor= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const sp = req.nextUrl.searchParams;
    const kind = sp.get("kind");
    const limit = Math.min(Math.max(Number(sp.get("limit")) || 100, 1), 200);
    const rows = await listResources(scope.dataId, {
      includeInactive: sp.get("inactive") === "1",
      kind: kind && (RESOURCE_KINDS as readonly string[]).includes(kind) ? (kind as ResourceKind) : null,
      cursor: decodeCursor(sp.get("cursor")),
      limit: limit + 1,
    });
    return NextResponse.json({ resources: rows.slice(0, limit), next_cursor: nextCursor(rows, limit) });
  } catch (err) {
    return schedulingError(err, "scheduling.resources.GET");
  }
}

/** POST /api/scheduling/resources — { kind, name, location_id?, capacity? } */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, ResourceInputSchema);
    if (!body.ok) return body.res;
    const resource = await createResource(scope.dataId, body.data);
    void recordAudit(scope, { action: "resource.created", entity: "resource", entityId: resource.id, after: { name: resource.name, kind: resource.kind }, req });
    return NextResponse.json({ resource }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "scheduling.resources.POST");
  }
}

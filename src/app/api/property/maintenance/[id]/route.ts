import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { getMaintenance, runMaintenanceAction } from "@/lib/property/maintenance";
import { MaintenanceAction } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One repair. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const request = await getMaintenance(scope.dataId, id);
    return request ? NextResponse.json({ request }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return propertyErrorResponse(err, "property.maintenance.[id].GET");
  }
}

/** Estimate, approve, assign, complete… Approving above the limit needs an owner, admin or manager. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, MaintenanceAction);
    if (!body.ok) return body.res;
    const request = await runMaintenanceAction(scope.dataId, id, body.data, { userId: scope.userId, canApprove: ["owner", "admin", "manager"].includes(scope.role) });
    await recordAudit(scope, { action: `maintenance.${body.data.action}`, entity: "prop_maintenance", entityId: id, after: { status: request.status, approval: request.approval_status }, req });
    return NextResponse.json({ request });
  } catch (err) {
    return propertyErrorResponse(err, "property.maintenance.[id].POST");
  }
}

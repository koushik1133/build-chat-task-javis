import { NextResponse, type NextRequest } from "next/server";
import { paramId, parseBody } from "@/lib/money/http";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { completeMaintenance, MaintenanceDoneSchema } from "@/lib/assets/assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/assets/maintenance/[id] — mark done (recurring items schedule the next one). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const g = await mfgGuard(req, { edit: true, bucket: "maint.done" });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, MaintenanceDoneSchema);
    if (!body.ok) return body.res;
    return NextResponse.json(await completeMaintenance(g.scope.dataId, await paramId(ctx), body.data));
  } catch (err) {
    return mfgErrorResponse(err, "assets.maintenance.id.POST");
  }
}

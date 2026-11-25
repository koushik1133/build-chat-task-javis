import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { TypeConfigSchema, loadTypeConfig, saveTypeConfig } from "@/lib/scheduling/availability";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/scheduling/booking-types/[id]/config — staff mode, staff, capacity, resources, payment. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    return NextResponse.json({ config: await loadTypeConfig(scope.dataId, await paramId(ctx)) });
  } catch (err) {
    return schedulingError(err, "scheduling.type-config.GET");
  }
}

/** PUT /api/scheduling/booking-types/[id]/config */
export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, TypeConfigSchema);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const config = await saveTypeConfig(scope.dataId, id, body.data);
    void recordAudit(scope, { action: "booking_type.scheduling_updated", entity: "booking_type", entityId: id, after: body.data, req });
    return NextResponse.json({ config });
  } catch (err) {
    return schedulingError(err, "scheduling.type-config.PUT");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { getManufacturingSettings, ManufacturingSettingsPatchSchema, updateManufacturingSettings } from "@/lib/manufacturing/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "settings" });
  if (!g.ok) return g.res;
  try {
    return NextResponse.json({ settings: await getManufacturingSettings(g.scope.dataId) });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.settings.GET");
  }
}

export async function PATCH(req: NextRequest) {
  const g = await mfgGuard(req, { edit: true, bucket: "settings.w", limit: 20 });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, ManufacturingSettingsPatchSchema);
    if (!body.ok) return body.res;
    const settings = await updateManufacturingSettings(g.scope.dataId, body.data);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "manufacturing.settings", entity: "organization", entityId: g.scope.dataId, after: { ...settings }, req });
    return NextResponse.json({ settings });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.settings.PATCH");
  }
}

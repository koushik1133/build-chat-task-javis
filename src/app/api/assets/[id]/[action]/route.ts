import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { assetSchedule, createMaintenance, DisposeSchema, disposeAsset, getAsset, listMaintenance, MaintenanceInputSchema } from "@/lib/assets/assets";
import { buildAssetLabelsPdf } from "@/lib/assets/label";
import { pdfResponse } from "@/lib/pdf/documents";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; action: string }> };

/** GET /api/assets/[id]/(schedule|maintenance|label) */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { id, action } = await ctx.params;
  if (!["schedule", "maintenance", "label"].includes(action)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const g = await mfgGuard(req, { edit: false, bucket: `asset.${action}` });
  if (!g.ok) return g.res;
  try {
    if (action === "schedule") return NextResponse.json(await assetSchedule(g.scope.dataId, id));
    if (action === "maintenance") return NextResponse.json({ maintenance: await listMaintenance(g.scope.dataId, { assetId: id }) });
    const asset = await getAsset(g.scope.dataId, id);
    if (!asset) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return pdfResponse(buildAssetLabelsPdf([asset]), req.nextUrl.searchParams.get("download") ? "attachment" : "inline");
  } catch (err) {
    return mfgErrorResponse(err, `assets.${action}.GET`);
  }
}

/** POST /api/assets/[id]/(dispose|maintenance) */
export async function POST(req: NextRequest, ctx: Ctx) {
  const { id, action } = await ctx.params;
  if (action !== "dispose" && action !== "maintenance") return NextResponse.json({ error: "not_found" }, { status: 404 });
  const g = await mfgGuard(req, { edit: true, bucket: `asset.${action}` });
  if (!g.ok) return g.res;
  try {
    if (action === "dispose") {
      const body = await parseBody(req, DisposeSchema);
      if (!body.ok) return body.res;
      const out = await disposeAsset(g.scope.dataId, id, body.data);
      void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "asset.disposed", entity: "asset", entityId: out.asset.id, after: { proceeds_minor: body.data.proceeds_minor, gain_minor: out.gain_minor }, req });
      return NextResponse.json(out);
    }
    const body = await parseBody(req, MaintenanceInputSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ maintenance: await createMaintenance(g.scope.dataId, id, body.data) }, { status: 201 });
  } catch (err) {
    return mfgErrorResponse(err, `assets.${action}.POST`);
  }
}

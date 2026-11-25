import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { activateBom, archiveBom, bomCostRollup, getBom, newBomVersion } from "@/lib/manufacturing/boms";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; action: string }> };

/** GET /api/manufacturing/boms/[id]/cost — multi-level cost roll-up. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { id, action } = await ctx.params;
  if (action !== "cost") return NextResponse.json({ error: "not_found" }, { status: 404 });
  const g = await mfgGuard(req, { edit: false, bucket: "bom.cost" });
  if (!g.ok) return g.res;
  try {
    const bom = await getBom(g.scope.dataId, id);
    if (!bom) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ bom_id: bom.id, ...(await bomCostRollup(g.scope.dataId, bom)) });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.boms.cost.GET");
  }
}

/** POST /api/manufacturing/boms/[id]/(activate|archive|version) */
export async function POST(req: NextRequest, ctx: Ctx) {
  const { id, action } = await ctx.params;
  if (!["activate", "archive", "version"].includes(action)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const g = await mfgGuard(req, { edit: true, bucket: "bom.action" });
  if (!g.ok) return g.res;
  try {
    const bom = action === "activate" ? await activateBom(g.scope.dataId, id) : action === "archive" ? await archiveBom(g.scope.dataId, id) : await newBomVersion(g.scope.dataId, id, g.scope.userId);
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: `bom.${action}`, entity: "bom", entityId: bom.id, req });
    return NextResponse.json({ bom }, { status: action === "version" ? 201 : 200 });
  } catch (err) {
    return mfgErrorResponse(err, `manufacturing.boms.${action}.POST`);
  }
}

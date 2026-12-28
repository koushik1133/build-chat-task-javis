import { NextResponse, type NextRequest } from "next/server";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { listMaintenance } from "@/lib/assets/assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/assets/maintenance?open=1&due_days= */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "maint.list" });
  if (!g.ok) return g.res;
  try {
    const sp = req.nextUrl.searchParams;
    const due = sp.get("due_days");
    return NextResponse.json({ maintenance: await listMaintenance(g.scope.dataId, { open: sp.get("open") === "1", dueWithinDays: due !== null && /^\d+$/.test(due) ? Number(due) : null }) });
  } catch (err) {
    return mfgErrorResponse(err, "assets.maintenance.GET");
  }
}

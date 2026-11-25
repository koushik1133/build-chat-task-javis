import { NextResponse, type NextRequest } from "next/server";
import { queryOne } from "@/lib/dsql";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { floorQueue } from "@/lib/manufacturing/production";
import { costViewer, viewOrder } from "@/lib/manufacturing/visibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/manufacturing/floor?all=1 — released / in-progress orders for the caller's staff profile (or everyone). */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "floor", area: "production" });
  if (!g.ok) return g.res;
  try {
    const me = await queryOne<{ id: string }>(
      `SELECT s.id FROM staff_profiles s JOIN memberships m ON m.id = s.membership_id WHERE s.user_id = $1 AND m.user_id = $2 AND s.active = TRUE LIMIT 1`,
      [g.scope.dataId, g.scope.userId]
    ).catch(() => null);
    const all = req.nextUrl.searchParams.get("all") === "1" || !me;
    const [viewer, orders] = await Promise.all([costViewer(g.scope), floorQueue(g.scope.dataId, all ? null : me?.id ?? null)]);
    return NextResponse.json({ staff_id: me?.id ?? null, orders: orders.map((o) => viewOrder(o, viewer)) });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.floor.GET");
  }
}

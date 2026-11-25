import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { PlannerRunSchema, runPlanner } from "@/lib/manufacturing/planner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/manufacturing/planner — plan from open orders, reorder points and BOMs. */
export async function GET(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "planner", limit: 30 });
  if (!g.ok) return g.res;
  try {
    return NextResponse.json({ plan: await runPlanner(g.scope.dataId) });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.planner.GET");
  }
}

/** POST /api/manufacturing/planner { demand?: [{product_id, qty, due_at}], include_orders? } — plan with extra demand (read-only). */
export async function POST(req: NextRequest) {
  const g = await mfgGuard(req, { edit: false, bucket: "planner", limit: 30 });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, PlannerRunSchema, 128_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ plan: await runPlanner(g.scope.dataId, body.data) });
  } catch (err) {
    return mfgErrorResponse(err, "manufacturing.planner.POST");
  }
}

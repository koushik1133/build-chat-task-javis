import { NextResponse, type NextRequest } from "next/server";
import { listFixes } from "@/lib/timeclock/fixes";
import { workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?status=pending|approved|rejected&staff_id= */
export async function GET(req: NextRequest) {
  const s = await workforceScope(req, false);
  if (!s.ok) return s.res;
  const q = req.nextUrl.searchParams;
  try {
    return NextResponse.json({ fixes: await listFixes(s.scope.dataId, { status: q.get("status"), staffId: q.get("staff_id") }) });
  } catch (err) {
    return workforceError(err, "time-clock.fixes.GET");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { whoIsIn } from "@/lib/timeclock/clock";
import { workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — everyone on the clock right now. */
export async function GET(req: NextRequest) {
  const s = await workforceScope(req, false);
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ people: await whoIsIn(s.scope.dataId) });
  } catch (err) {
    return workforceError(err, "time-clock.on-clock.GET");
  }
}

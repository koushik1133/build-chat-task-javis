import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { listSeries } from "@/lib/scheduling/enrolments";
import { enrolError } from "@/lib/scheduling/enrolments-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scheduling/class-series: repeating classes with sessions left and people enrolled. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    return NextResponse.json({ series: await listSeries(scope.dataId) });
  } catch (err) {
    return enrolError(err, "scheduling.class-series.GET");
  }
}

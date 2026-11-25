import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { addDays, isYmd, ymd } from "@/lib/property/pure";
import { listHousekeeping } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Housekeeping board. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const from = isYmd(sp.get("from")) ? (sp.get("from") as string) : ymd(new Date());
    const to = isYmd(sp.get("to")) ? (sp.get("to") as string) : addDays(from, 7);
    return NextResponse.json({ tasks: await listHousekeeping(scope.dataId, { from, to }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.housekeeping.GET");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { NO_STORE, propertyErrorResponse, propertyRateLimit } from "@/lib/property/http";
import { listStayUnits, listVacancies } from "@/lib/property/public";
import { resolveOrg } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/public/:org — listed homes and bookable stays. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ org: string }> }) {
  try {
    const limited = await propertyRateLimit(req, "list", 60);
    if (limited) return limited;
    const o = await resolveOrg((await ctx.params).org);
    if (!o) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const [homes, stays] = await Promise.all([listVacancies(o.dataId), listStayUnits(o.dataId)]);
    return NextResponse.json({ homes, stays }, { headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.public.list");
  }
}

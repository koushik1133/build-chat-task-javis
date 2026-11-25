import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { listApplications } from "@/lib/property/leasing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/applications?status=&unit_id= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const applications = await listApplications(scope.dataId, { status: sp.get("status"), unitId: sp.get("unit_id") });
    // Income and work are for the people who decide.
    return NextResponse.json({ applications: scope.can("billing", true) ? applications : applications.map((a) => ({ ...a, income_minor: null, employment: null })) });
  } catch (err) {
    return propertyErrorResponse(err, "property.applications.GET");
  }
}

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
    return NextResponse.json({ applications: await listApplications(scope.dataId, { status: sp.get("status"), unitId: sp.get("unit_id") }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.applications.GET");
  }
}

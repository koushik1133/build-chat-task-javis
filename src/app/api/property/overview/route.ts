import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { listApplications } from "@/lib/property/leasing";
import { listMaintenance } from "@/lib/property/maintenance";
import { ymd, addDays } from "@/lib/property/pure";
import { propertyReport } from "@/lib/property/reports";
import { orgFor } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/overview: headline numbers for the page (occupancy and revenue of the last 30 days, arrears, open work). */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const to = addDays(ymd(new Date()), 1);
    const [report, applications, repairs, org] = await Promise.all([propertyReport(scope.dataId, addDays(to, -30), to), listApplications(scope.dataId, { status: "new" }), listMaintenance(scope.dataId, { status: "open" }), orgFor(scope.dataId)]);
    return NextResponse.json({ org_slug: org?.slug ?? null, units: report.units.length, occupancy_pct: report.occupancy_pct, revenue: report.revenue, arrears: report.arrears.totals.map((t) => ({ currency: t.currency, total_minor: t.total_minor })), new_applications: applications.length, open_repairs: repairs.length, awaiting_approval: repairs.filter((r) => r.approval_status === "pending").length, can_approve: ["owner", "admin", "manager"].includes(scope.role) });
  } catch (err) {
    return propertyErrorResponse(err, "property.overview.GET");
  }
}

import { dateOrNull } from "@/lib/date-param";
import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { StaffStay } from "@/lib/property/pure";
import { bookByStaff, listStays } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/stays?status=&unit_id=&from=&to= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    return NextResponse.json({ stays: await listStays(scope.dataId, { status: sp.get("status"), unitId: sp.get("unit_id"), from: dateOrNull(sp.get("from")), to: dateOrNull(sp.get("to")), upcoming: sp.get("upcoming") === "1" }) });
  } catch (err) {
    return propertyErrorResponse(err, "property.stays.GET");
  }
}

/** Book for a guest; they get a payment link. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, StaffStay);
    if (!body.ok) return body.res;
    const out = await bookByStaff(scope.dataId, body.data);
    await recordAudit(scope, { action: "stay.create", entity: "prop_stay", entityId: out.stay.id, after: { code: out.stay.code }, req });
    return NextResponse.json({ stay: out.stay, pay_url: out.pay_url }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.stays.POST");
  }
}

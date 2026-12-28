import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { listLeases } from "@/lib/property/leasing";
import { addDays, isYmd, daysBetween, ymd } from "@/lib/property/pure";
import { listBlocks, listStays } from "@/lib/property/stays";
import { listUnits } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Availability calendar: units with their leases, stays and blocks between two days. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const from = isYmd(sp.get("from")) ? (sp.get("from") as string) : ymd(new Date());
    const to = isYmd(sp.get("to")) ? (sp.get("to") as string) : addDays(from, 31);
    if (daysBetween(from, to) <= 0 || daysBetween(from, to) > 120) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
    const [units, stays, blocks, leases] = await Promise.all([listUnits(scope.dataId), listStays(scope.dataId, { from, to, limit: 500, upcoming: true }), listBlocks(scope.dataId, { from, to }), listLeases(scope.dataId, { limit: 500 })]);
    const live = leases.filter((l) => ["out_for_signature", "signed", "active", "notice"].includes(l.status) && l.start_date < to && (!l.end_date || l.end_date >= from));
    return NextResponse.json({ from, to, units: units.map((u) => ({ id: u.id, name: u.name, property_name: u.property_name, stays_enabled: u.stays_enabled })), stays: stays.filter((s) => !["cancelled", "expired", "no_show"].includes(s.status)), blocks, leases: live.map((l) => ({ id: l.id, unit_id: l.unit_id, number: l.number, tenant_name: l.tenant_name, start_date: l.start_date, end_date: l.end_date })) });
  } catch (err) {
    return propertyErrorResponse(err, "property.calendar.GET");
  }
}

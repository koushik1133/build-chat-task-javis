import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { getBookingType, availableSlots } from "@/lib/calendar/booking";
import { advancedSlots, isAdvanced, loadTypeConfig } from "@/lib/scheduling/availability";
import { NO_STORE, schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scheduling/slots?type=&from=&to=&staff_id= — open slots with the staff / resources each would use. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const sp = req.nextUrl.searchParams;
    const type = await getBookingType(scope.dataId, sp.get("type") ?? "");
    if (!type) return NextResponse.json({ error: "not_found", detail: "Booking type not found" }, { status: 404 });
    const from = sp.get("from") ? new Date(sp.get("from") as string) : new Date();
    const to = sp.get("to") ? new Date(sp.get("to") as string) : new Date(from.getTime() + 7 * 86_400_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
    if (to.getTime() - from.getTime() > 62 * 86_400_000) return NextResponse.json({ error: "range_too_large" }, { status: 400 });
    const cfg = await loadTypeConfig(scope.dataId, type.id);
    if (!isAdvanced(cfg)) {
      const r = await availableSlots(type, from, to);
      return NextResponse.json({ timezone: r.timezone, slots: r.slots.map((s) => ({ start: s, staffIds: [], resourceIds: [], seatsLeft: 1 })) }, { headers: NO_STORE });
    }
    const r = await advancedSlots(type, cfg, from, to, new Date(), { staffId: sp.get("staff_id") });
    return NextResponse.json(r, { headers: NO_STORE });
  } catch (err) {
    return schedulingError(err, "scheduling.slots.GET");
  }
}

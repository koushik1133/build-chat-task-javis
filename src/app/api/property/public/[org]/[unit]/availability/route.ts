import { NextResponse, type NextRequest } from "next/server";
import { NO_STORE, propertyErrorResponse, propertyRateLimit } from "@/lib/property/http";
import { addDays, daysBetween, isYmd, refundShareBp, todayIn } from "@/lib/property/pure";
import { priceStay, unavailableNights } from "@/lib/property/stays";
import { getUnitBySlug, resolveOrg } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?from=&to= → nights taken; with ?check_in=&check_out=&guests= also the price. Never who or why. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ org: string; unit: string }> }) {
  try {
    const limited = await propertyRateLimit(req, "availability", 120);
    if (limited) return limited;
    const { org, unit: slug } = await ctx.params;
    const o = await resolveOrg(org);
    const unit = o ? await getUnitBySlug(o.dataId, slug) : null;
    if (!o || !unit || !unit.stays_enabled) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const sp = req.nextUrl.searchParams;
    const today = todayIn(unit.timezone);
    const asked = sp.get("from");
    const from = isYmd(asked) && asked > today ? asked : today;
    const until = sp.get("to");
    const to = isYmd(until) && daysBetween(from, until) > 0 && daysBetween(from, until) <= 190 ? until : addDays(from, 62);
    const taken = [...(await unavailableNights(o.dataId, unit.id, from, to))].sort();
    const checkIn = sp.get("check_in");
    const checkOut = sp.get("check_out");
    if (!isYmd(checkIn) || !isYmd(checkOut)) return NextResponse.json({ from, to, taken, quote: null }, { headers: NO_STORE });
    if (checkIn < today) return NextResponse.json({ error: "dates_invalid" }, { status: 422, headers: NO_STORE });
    const { quote } = await priceStay(o.dataId, unit, { check_in: checkIn, check_out: checkOut, guests: Math.max(1, Math.min(100, Math.trunc(Number(sp.get("guests") ?? "1")) || 1)) });
    const clash = (await unavailableNights(o.dataId, unit.id, checkIn, checkOut)).size > 0;
    return NextResponse.json({ from, to, taken, available: !clash, quote: { nights: quote.nights.length, nights_minor: quote.nights_minor, discount_minor: quote.discount_minor, cleaning_minor: quote.cleaning_minor, tax_minor: quote.tax_minor, levy_minor: quote.levy_minor, total_minor: quote.total_minor, currency: unit.currency, refund_now_bp: refundShareBp(unit.cancellation_policy, daysBetween(today, checkIn)) } }, { headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.public.availability");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { NO_STORE, propertyErrorResponse, propertyRateLimit } from "@/lib/property/http";
import { PublicStay } from "@/lib/property/pure";
import { bookPublic } from "@/lib/property/stays";
import { getUnitBySlug, resolveOrg } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST — hold the nights and return the payment link. Priced on the server; two guests can never get the same night. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ org: string; unit: string }> }) {
  try {
    const limited = (await propertyRateLimit(req, "book", 10)) ?? (await propertyRateLimit(req, "book-hour", 30, 60 * 60_000));
    if (limited) return limited;
    const { org, unit: slug } = await ctx.params;
    const o = await resolveOrg(org);
    const unit = o ? await getUnitBySlug(o.dataId, slug) : null;
    if (!o || !unit || !unit.stays_enabled) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, PublicStay, 16_000);
    if (!body.ok) return body.res;
    const out = await bookPublic(o.dataId, unit, body.data);
    return NextResponse.json({ code: out.stay.code, status: out.stay.status, total_minor: out.stay.total_minor, currency: out.stay.currency, hold_expires_at: out.stay.hold_expires_at, pay_url: out.pay_url, booking_path: `/stay/${encodeURIComponent(o.slug)}/booking/${out.token}` }, { status: 201, headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.public.book");
  }
}

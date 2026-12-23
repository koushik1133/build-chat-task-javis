import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { parseBody } from "@/lib/money/http";
import { recordConsent } from "@/lib/privacy/consent";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { confirmByToken, peekConfirmation } from "@/lib/scheduling/confirmations";
import { NO_STORE, schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string }> };

async function limited(req: NextRequest): Promise<NextResponse | null> {
  const { allowed } = await rateLimitAsync(`book-confirm:${clientIp(req)}`, 30, 60_000);
  return allowed ? null : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
}

/** GET /api/book/[org]/classes/confirm?token= — what the emailed link would confirm. Changes nothing. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const block = await limited(req);
  if (block) return block;
  try {
    const org = await resolveOrgBySlug((await ctx.params).org);
    const token = req.nextUrl.searchParams.get("token") ?? "";
    if (!org || !token || token.length > 128) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const r = await peekConfirmation(org.dataId, token);
    if (r.state !== "ok") return NextResponse.json({ error: r.state }, { status: r.state === "expired" ? 410 : 404, headers: NO_STORE });
    return NextResponse.json({ confirmation: r.view }, { headers: NO_STORE });
  } catch (err) {
    return schedulingError(err, "book.confirm.GET");
  }
}

const Body = z.object({ token: z.string().min(1).max(128) }).strict();

/** POST /api/book/[org]/classes/confirm — { token } book the seat / use the credit (single use, 410 once expired). */
export async function POST(req: NextRequest, ctx: Ctx) {
  const block = await limited(req);
  if (block) return block;
  try {
    const org = await resolveOrgBySlug((await ctx.params).org);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, Body, 1_024);
    if (!body.ok) return body.res;
    const r = await confirmByToken(org.dataId, body.data.token);
    if (r.kind === "credit") return NextResponse.json({ credit: { applied: true } }, { headers: NO_STORE });
    if (r.kind === "member") return NextResponse.json({ member: { covered: true } }, { headers: NO_STORE });
    const { booked } = r;
    if (r.marketing !== null && booked.contactCreated && booked.seat.contact_id) {
      const evidence = { ip: clientIp(req), ua: req.headers.get("user-agent"), text_version: "booking:classes" };
      for (const purpose of ["marketing_email", "marketing_sms"] as const) void recordConsent(org.dataId, { kind: "contact", id: booked.seat.contact_id }, purpose, r.marketing ? "granted" : "withdrawn", "form", evidence).catch(() => undefined);
    }
    const payment = booked.payment ? { payment: { url: booked.payment.url, amount_minor: booked.payment.amountMinor, currency: booked.payment.currency } } : {};
    return NextResponse.json({ seat: { id: booked.seat.id, status: booked.seat.status, usedCredit: Boolean(booked.packId) }, cancelPath: `/book/cancel/${booked.cancelToken}?kind=class`, ...payment }, { status: 201, headers: NO_STORE });
  } catch (err) {
    return schedulingError(err, "book.confirm.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { parseBody } from "@/lib/money/http";
import { claimOffer, getOffer } from "@/lib/scheduling/classes";
import { NO_STORE, schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function limited(req: NextRequest): Promise<NextResponse | null> {
  const { allowed } = await rateLimitAsync(`book-claim:${clientIp(req)}`, 30, 60_000);
  return allowed ? null : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
}

/** GET /api/book/[org]/classes/claim?token= — what the waitlist offer is for, and until when. */
export async function GET(req: NextRequest) {
  const block = await limited(req);
  if (block) return block;
  try {
    const token = req.nextUrl.searchParams.get("token") ?? "";
    if (!token || token.length > 128) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const r = await getOffer(token);
    if (r.state !== "ok") return NextResponse.json({ error: r.state }, { status: r.state === "expired" ? 410 : 404, headers: NO_STORE });
    const { entry, session, typeName, timezone } = r.offer;
    return NextResponse.json({ offer: { name: entry.name, className: typeName, startsAt: new Date(session.starts_at).toISOString(), timezone, expiresAt: entry.offer_expires_at ? new Date(entry.offer_expires_at).toISOString() : null } }, { headers: NO_STORE });
  } catch (err) {
    return schedulingError(err, "book.claim.GET");
  }
}

const Body = z.object({ token: z.string().min(1).max(128) }).strict();

/** POST /api/book/[org]/classes/claim — { token } take the offered seat (single use, 410 once expired). */
export async function POST(req: NextRequest) {
  const block = await limited(req);
  if (block) return block;
  try {
    const body = await parseBody(req, Body, 1_024);
    if (!body.ok) return body.res;
    const booked = await claimOffer(body.data.token);
    return NextResponse.json({ seat: { id: booked.seat.id, status: booked.seat.status }, cancelPath: `/book/cancel/${booked.cancelToken}?kind=class`, ...(booked.payment ? { payment: { url: booked.payment.url, amount_minor: booked.payment.amountMinor, currency: booked.payment.currency } } : {}) }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "book.claim.POST");
  }
}

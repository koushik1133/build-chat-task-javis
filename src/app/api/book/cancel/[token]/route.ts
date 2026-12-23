import { clientIp as trustedClientIp } from "@/lib/request-limits";
import { NextRequest, NextResponse } from "next/server";
import { rateLimitAsync } from "@/lib/request-limits";
import { cancelBookingByToken } from "@/lib/calendar/booking";
import { ClassError, cancelSeatByToken } from "@/lib/scheduling/classes";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ token: string }> };

/** POST /api/book/cancel/[token] — customer self-cancel. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const ip = trustedClientIp(req);
  if (!(await rateLimitAsync(`book-cancel:${ip}`, 60, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const { token } = await ctx.params;
    if (!token || token.length > 128) return NextResponse.json({ error: "not_found" }, { status: 404 });
    // `?kind=class` (or a token that matches no appointment) cancels a class seat instead.
    const booking = req.nextUrl.searchParams.get("kind") === "class" ? null : await cancelBookingByToken(token);
    if (!booking) {
      const seat = await cancelSeatByToken(token);
      if (!seat) return NextResponse.json({ error: "not_found" }, { status: 404 });
      const money = seat.money ? { money: { amount_minor: seat.money.paid_minor, currency: seat.money.currency, refunded: seat.money.refunded } } : {};
      return NextResponse.json({ ok: true, seat: { id: seat.id, status: seat.status }, ...money });
    }
    return NextResponse.json({ ok: true, booking: { id: booking.id, startsAt: booking.starts_at, status: booking.status } });
  } catch (err) {
    // A class that has started (class_started) or a seat that is no longer booked (seat_closed): a plain refusal, not a crash.
    if (err instanceof ClassError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
    console.error("[book/cancel] failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

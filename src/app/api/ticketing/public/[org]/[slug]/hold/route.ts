import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { clientIp } from "@/lib/request-limits";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { createHold, getHoldByToken, releaseHold } from "@/lib/ticketing/holds";
import { HoldRequestSchema } from "@/lib/ticketing/pure";
import { getEventBySlug, resolveOrgBySlug } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; slug: string }> };

async function resolve(ctx: Ctx) {
  const { org, slug } = await ctx.params;
  const o = await resolveOrgBySlug(org);
  const event = o ? await getEventBySlug(o.dataId, slug) : null;
  return o && event && event.status !== "draft" ? { dataId: o.dataId, event } : null;
}

/** POST — reserve seats for a few minutes (conditional decrements: the last seat goes to exactly one buyer). Returns the hold token once. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await ticketingRateLimit(req, "hold", 30);
    if (limited) return limited;
    const r = await resolve(ctx);
    if (!r) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, HoldRequestSchema, 16_000);
    if (!body.ok) return body.res;
    if (body.data.access_code) {
      const guess = await ticketingRateLimit(req, "code", 20);
      if (guess) return guess;
    }
    const { token, hold } = await createHold(r.dataId, r.event, body.data, new Date(), { clientIp: clientIp(req) });
    const subtotal = hold.lines.reduce((s, l) => s + l.qty * l.unit_minor, 0);
    return NextResponse.json(
      { hold_token: token, expires_at: hold.expires_at, seats: hold.seats, currency: r.event.currency, subtotal_minor: subtotal, lines: hold.lines.map((l) => ({ ticket_type_id: l.ticket_type_id, name: l.name, qty: l.qty, unit_minor: l.unit_minor })) },
      { status: 201, headers: NO_STORE }
    );
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.public.hold");
  }
}

const ReleaseBody = z.object({ hold_token: z.string().min(10).max(128) }).strict();

/** DELETE — the buyer changed their mind: give the seats back now instead of at expiry. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await ticketingRateLimit(req, "hold", 30);
    if (limited) return limited;
    const r = await resolve(ctx);
    if (!r) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, ReleaseBody);
    if (!body.ok) return body.res;
    const hold = await getHoldByToken(r.dataId, body.data.hold_token);
    if (!hold || hold.event_id !== r.event.id) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const released = await releaseHold(r.dataId, hold.id, "released", ["active"]);
    return NextResponse.json({ released }, { headers: NO_STORE });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.public.release");
  }
}

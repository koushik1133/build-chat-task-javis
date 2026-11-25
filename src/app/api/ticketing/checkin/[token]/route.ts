import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { NO_STORE, ticketingErrorResponse, ticketingRateLimit } from "@/lib/ticketing/http";
import { doorCounts, resolveDoorToken, scanTicket, searchDoor } from "@/lib/ticketing/checkin";
import { ScanBatchSchema, ScanSchema } from "@/lib/ticketing/pure";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

/** GET /api/ticketing/checkin/:token?q= — event header, live counts, and (with q) manual search. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await ticketingRateLimit(req, "door", 600);
    if (limited) return limited;
    const { token } = await ctx.params;
    const door = await resolveDoorToken(token);
    if (!door) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const q = req.nextUrl.searchParams.get("q");
    const [counts, results] = await Promise.all([doorCounts(door.dataId, door.event.id), q ? searchDoor(door, q) : Promise.resolve(null)]);
    return NextResponse.json(
      { event: { title: door.event.title, starts_at: door.event.starts_at, ends_at: door.event.ends_at, timezone: door.event.timezone, status: door.event.status }, link: { label: door.link.label, gate: door.link.gate }, counts, results },
      { headers: NO_STORE }
    );
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.door.GET");
  }
}

const Body = z.union([ScanSchema, ScanBatchSchema]);

/** POST /api/ticketing/checkin/:token — one scan `{code, gate?, client_scan_id?}` or an offline batch `{scans: [...]}`. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await ticketingRateLimit(req, "door-scan", 600);
    if (limited) return limited;
    const { token } = await ctx.params;
    const door = await resolveDoorToken(token);
    if (!door) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, Body, 64_000);
    if (!body.ok) return body.res;
    if ("scans" in body.data) {
      const results = [];
      for (const s of body.data.scans) results.push({ client_scan_id: s.client_scan_id ?? null, ...(await scanTicket(door, s)) });
      return NextResponse.json({ results, counts: await doorCounts(door.dataId, door.event.id) }, { headers: NO_STORE });
    }
    const out = await scanTicket(door, body.data);
    return NextResponse.json({ ...out, counts: await doorCounts(door.dataId, door.event.id) }, { status: 200, headers: NO_STORE });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.door.POST");
  }
}

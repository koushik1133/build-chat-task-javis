import { NextResponse, type NextRequest } from "next/server";
import { posError } from "@/lib/pos/http";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { publicErrorCode } from "@/lib/restaurant/public-errors";
import { NO_STORE, ok, parseBody } from "@/lib/restaurant/http";
import { bumpTicket, checkPass, fireNextFromKitchen, KitchenActionSchema, kitchenView, recallTicket, resolveKitchen, unlockKitchen } from "@/lib/restaurant/kitchen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };
const PASS = "x-kitchen-pass";

async function limited(req: NextRequest, bucket: string, limit: number): Promise<NextResponse | null> {
  const { allowed } = await rateLimitAsync(`kitchen:${bucket}:${clientIp(req)}`, limit, 60_000);
  return allowed ? null : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } });
}

/** GET — tickets for this screen (polled). With a PIN set, the pass from `unlock` is required. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const stop = await limited(req, "poll", 600);
    if (stop) return stop;
    const k = await resolveKitchen((await ctx.params).token);
    if (!k) return ok({ error: "not_found" }, 404);
    if (!checkPass(k, req.headers.get(PASS))) return ok({ error: "pin_required" }, 401);
    return ok(await kitchenView(k.dataId, k.name, k.stationIds));
  } catch (err) {
    return publicErrorCode(err) ?? posError(err, "kitchen.GET");
  }
}

/** POST — unlock, bump, recall, fire the next course. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const stop = await limited(req, "act", 300);
    if (stop) return stop;
    const k = await resolveKitchen((await ctx.params).token);
    if (!k) return ok({ error: "not_found" }, 404);
    const body = await parseBody(req, KitchenActionSchema, 2_000);
    if (!body.ok) return body.res;
    const b = body.data;
    if (b.action === "unlock") {
      const guess = await limited(req, "pin", 15);
      if (guess) return guess;
      return ok({ pass: k.needsPin ? await unlockKitchen(k, b.pin) : "" });
    }
    if (!checkPass(k, req.headers.get(PASS))) return ok({ error: "pin_required" }, 401);
    if (b.action === "bump") await bumpTicket(k.dataId, k.stationIds, b.ticket_id);
    else if (b.action === "recall") await recallTicket(k.dataId, k.stationIds, b.ticket_id);
    else await fireNextFromKitchen(k.dataId, k.stationIds, b.ticket_id);
    return ok(await kitchenView(k.dataId, k.name, k.stationIds));
  } catch (err) {
    return publicErrorCode(err) ?? posError(err, "kitchen.POST");
  }
}

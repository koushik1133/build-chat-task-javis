import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { reputationError } from "@/lib/reputation/errors";
import { chooseLocation, disconnectSource, getSource, sourceLocations, syncSource } from "@/lib/reputation/sources";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET: the locations the connected account offers. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "settings", edit: true });
    return NextResponse.json({ locations: await sourceLocations(scope.dataId, await paramId(ctx)) });
  } catch (err) {
    return reputationError(err, "reputation.source.GET");
  }
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync") }).strict(),
  z.object({ action: z.literal("choose"), location_ref: z.string().min(1).max(200) }).strict(),
  z.object({ action: z.literal("disconnect") }).strict(),
]);

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const id = await paramId(ctx);
    await requireScope();
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    const a = body.data;
    // Connections are a settings matter; pulling new reviews is everyday work.
    const scope = await requireScope(a.action === "sync" ? { area: "crm", edit: true } : { area: "settings", edit: true });
    let extra: Record<string, unknown> = {};
    if (a.action === "sync") {
      if (!(await rateLimitAsync(`review-sync:${scope.dataId}`, 6, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
      extra = { result: await syncSource(scope.dataId, id) };
    } else if (a.action === "choose") await chooseLocation(scope.dataId, id, a.location_ref);
    else await disconnectSource(scope.dataId, id);
    if (a.action !== "sync") await recordAudit(scope, { action: `review_source.${a.action}`, entity: "review_source", entityId: id, req });
    return NextResponse.json({ source: await getSource(scope.dataId, id), ...extra });
  } catch (err) {
    return reputationError(err, "reputation.source.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { rateLimitAsync } from "@/lib/request-limits";
import { removeFeed, syncFeed } from "@/lib/property/ics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Read the calendar now. */
export async function POST(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    if (!(await rateLimitAsync(`prop:feed:${scope.dataId}`, 20, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    return NextResponse.json(await syncFeed(scope.dataId, id));
  } catch (err) {
    return propertyErrorResponse(err, "property.feeds.[id].POST");
  }
}

/** Remove the calendar and its blocks. */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    return (await removeFeed(scope.dataId, id)) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return propertyErrorResponse(err, "property.feeds.[id].DELETE");
  }
}

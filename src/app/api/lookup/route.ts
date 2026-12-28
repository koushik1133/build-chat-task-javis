import { NextResponse, type NextRequest } from "next/server";
import { requireScope, scopeErrorResponse, type Scope } from "@/lib/auth/scope";
import { rateLimitAsync } from "@/lib/request-limits";
import { isLookupKind } from "@/lib/lookup/kinds";
import { lookupArea, lookupItems } from "@/lib/lookup/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/lookup?kind=invoice&q=smith (or &ids=a,b): what a picker shows. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const kind = sp.get("kind");
  if (!isLookupKind(kind)) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  let scope: Scope;
  try {
    scope = await requireScope({ area: lookupArea(kind) });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await rateLimitAsync(`lookup:${scope.userId}`, 600, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const ids = sp.get("ids");
    const items = await lookupItems(scope.dataId, kind, ids === null ? { q: sp.get("q") } : { ids: ids.split(",").map((v) => v.slice(0, 200)) });
    return NextResponse.json({ items }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("[lookup]", kind, err);
    return NextResponse.json({ error: "internal_error", detail: "Could not search just now. Try again." }, { status: 500 });
  }
}

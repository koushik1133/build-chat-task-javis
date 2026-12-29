import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { createQuote, listQuotes } from "@/lib/money/quotes";
import { withFollowups } from "@/lib/money/quote-followups";
import { getBillingSettings } from "@/lib/money/settings";
import { QuoteBodySchema, errorResponse, parseBody } from "@/lib/money/http";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";

export const runtime = "nodejs";

/**
 * GET /api/quotes?status=
 *   view=picker          only what a drop-down or a label needs (id, number, status, contact)
 *   limit= / cursor=     one page, newest first, with `next_cursor`
 * With neither, the newest 100 in full.
 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status") ?? undefined;
    if (sp.get("view") === "picker") {
      const rows = await listQuotes(scope.dataId, { status });
      return NextResponse.json({ quotes: rows.map((q) => ({ id: q.id, number: q.number, status: q.status, contact_name: q.contact_name })) });
    }
    if (sp.has("limit") || sp.has("cursor")) {
      const list = parseListParams(req.nextUrl, { limit: 50 });
      if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
      const pg = page(await listQuotes(scope.dataId, { status, cursor: list.cursor, limit: list.limit + 1 }), list.limit, (r) => normaliseCursor(r));
      const [quotes, settings] = await Promise.all([withFollowups(scope.dataId, pg.data), getBillingSettings(scope.dataId)]);
      return NextResponse.json({ quotes, next_cursor: pg.next_cursor, followups_enabled: settings.quote_followups_enabled });
    }
    const quotes = await listQuotes(scope.dataId, { status });
    return NextResponse.json({ quotes });
  } catch (err) {
    return errorResponse(err, "quotes.GET");
  }
}

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, QuoteBodySchema);
    if (!body.ok) return body.res;
    const quote = await createQuote(scope.dataId, { ...body.data, items: body.data.items ?? [] });
    return NextResponse.json({ quote }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "quotes.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { issueAnnualReceipts, listReceipts } from "@/lib/fundraising/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/receipts?kind=single|annual&status=issued|void&year=&cursor=&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const url = new URL(req.url);
    const sp = url.searchParams;
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
    const kind = sp.get("kind");
    const status = sp.get("status");
    const year = sp.get("year");
    if (kind && kind !== "single" && kind !== "annual") return NextResponse.json({ error: "invalid_kind" }, { status: 400 });
    if (status && status !== "issued" && status !== "void") return NextResponse.json({ error: "invalid_status" }, { status: 400 });
    if (year && !/^\d{4}$/.test(year)) return NextResponse.json({ error: "invalid_year" }, { status: 400 });
    const rows = await listReceipts(scope.dataId, { kind: (kind as "single" | "annual" | null) || null, status: (status as "issued" | "void" | null) || null, year: year ? Number(year) : null, contactId: sp.get("contact_id"), cursor: list.cursor, limit: list.limit + 1 });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ receipts: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.receipts.GET");
  }
}

const Body = z.object({ action: z.literal("annual"), year: z.number().int().min(2000).max(2100), email: z.boolean().optional() }).strict();

/** POST /api/fundraising/receipts { action: "annual", year } — issue consolidated receipts now (idempotent). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const r = await issueAnnualReceipts(scope.dataId, body.data.year, { limit: 500, email: body.data.email });
    await recordAudit(scope, { action: "fund_receipt.annual", entity: "fund_receipt", entityId: null, after: { year: body.data.year, ...r }, req });
    return NextResponse.json(r);
  } catch (err) {
    return fundErrorResponse(err, "fundraising.receipts.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { decodeCursor, page } from "@/lib/public-api/pagination";
import { createDeal, listDeals } from "@/lib/sales/deals";
import { salesError, salesScope } from "@/lib/sales/http";
import { DEAL_STATUSES, DealInputSchema, type DealStatus } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BOARD_CLOSED_DAYS = 30;

/** GET /api/sales/deals?view=board|table&pipeline_id=&status=&owner=&q=&cursor= */
export async function GET(req: NextRequest) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const p = new URL(req.url).searchParams;
    const status = p.get("status");
    const board = p.get("view") === "board";
    const limit = board ? 500 : Math.min(Math.max(Number(p.get("limit")) || 50, 1), 200);
    const rows = await listDeals(s.scope.dataId, {
      pipeline_id: p.get("pipeline_id")?.slice(0, 100) || null,
      status: status && (DEAL_STATUSES as readonly string[]).includes(status) ? (status as DealStatus) : null,
      owner_user_id: p.get("owner")?.slice(0, 100) || null,
      contact_id: p.get("contact_id")?.slice(0, 100) || null,
      q: p.get("q")?.slice(0, 200) || null,
      closedSince: board ? new Date(Date.now() - BOARD_CLOSED_DAYS * 86_400_000).toISOString() : null,
      cursor: board ? null : decodeCursor(p.get("cursor")),
      limit: limit + 1,
    });
    const out = page(rows, limit, (r) => ({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ deals: out.data, next_cursor: out.next_cursor });
  } catch (err) {
    return salesError(err, "sales.deals.GET");
  }
}

export async function POST(req: NextRequest) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, DealInputSchema);
  if (!body.ok) return body.res;
  try {
    const deal = await createDeal(s.scope.dataId, body.data, { actorId: s.scope.userId });
    void recordAudit(s.scope, { action: "deal.create", entity: "deal", entityId: deal.id, after: { title: deal.title, value_minor: deal.value_minor, currency: deal.currency }, req });
    return NextResponse.json({ deal }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.deals.POST");
  }
}

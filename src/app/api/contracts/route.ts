import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ContractCreateSchema, ContractListQuerySchema } from "@/lib/contracts/schemas";
import { createContract, listContracts } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/contracts?status=&type=&counterparty_kind=&owner=&tag=&q=&ending_within_days=&cursor=&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const url = new URL(req.url);
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
    const parsed = ContractListQuerySchema.safeParse(Object.fromEntries([...url.searchParams.entries()].filter(([k, v]) => v !== "" && ["status", "type", "counterparty_kind", "owner", "tag", "ending_within_days"].includes(k))));
    if (!parsed.success) return NextResponse.json({ error: "invalid_query", detail: parsed.error.flatten() }, { status: 400 });
    const rows = await listContracts(scope.dataId, { ...parsed.data, q: list.q, cursor: list.cursor, limit: list.limit + 1 });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ contracts: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return contractErrorResponse(err, "contracts.GET");
  }
}

/** POST /api/contracts — create a draft contract. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, ContractCreateSchema);
    if (!body.ok) return body.res;
    const contract = await createContract(scope.dataId, body.data, scope.userId);
    return NextResponse.json({ contract }, { status: 201 });
  } catch (err) {
    return contractErrorResponse(err, "contracts.POST");
  }
}

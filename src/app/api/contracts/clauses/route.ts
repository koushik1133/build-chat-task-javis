import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { createClause, listClauses } from "@/lib/contracts/clauses";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ClauseCreateSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/contracts/clauses?q=&category=&archived=1 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const sp = new URL(req.url).searchParams;
    const clauses = await listClauses(scope.dataId, { includeArchived: sp.get("archived") === "1", q: sp.get("q")?.slice(0, 200) ?? null, category: sp.get("category")?.slice(0, 60) || null });
    return NextResponse.json({ clauses });
  } catch (err) {
    return contractErrorResponse(err, "contracts.clauses.GET");
  }
}

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, ClauseCreateSchema, 128_000);
    if (!body.ok) return body.res;
    if (body.data.approved && !["owner", "admin", "manager"].includes(scope.role)) {
      return NextResponse.json({ error: "forbidden", detail: "Only owners, admins and managers can approve library clauses" }, { status: 403 });
    }
    return NextResponse.json({ clause: await createClause(scope.dataId, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return contractErrorResponse(err, "contracts.clauses.POST");
  }
}

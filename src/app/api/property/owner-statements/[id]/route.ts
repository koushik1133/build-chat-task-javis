import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { getStatement, statementCsv } from "@/lib/property/owners";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One statement; ?format=csv downloads it. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const s = await getStatement(scope.dataId, id);
    if (!s) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (req.nextUrl.searchParams.get("format") !== "csv") return NextResponse.json({ statement: s });
    return new Response(statementCsv(s), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="statement-${s.period_key}.csv"`, "Cache-Control": "private, no-store" } });
  } catch (err) {
    return propertyErrorResponse(err, "property.owner-statements.[id].GET");
  }
}

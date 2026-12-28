import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { getBranding } from "@/lib/branding";
import { businessName } from "@/lib/money/quotes";
import { pdfResponse } from "@/lib/pdf/documents";
import { renderOwnerStatementPdf } from "@/lib/pdf/owner-statement";
import { documentHash } from "@/lib/pdf/quote-document";
import { propertyErrorResponse } from "@/lib/property/http";
import { getStatement, statementCsv } from "@/lib/property/owners";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One statement; ?format=csv or ?format=pdf downloads it. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const s = await getStatement(scope.dataId, id);
    if (!s) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const format = req.nextUrl.searchParams.get("format");
    if (format === "pdf") {
      const [branding, business] = await Promise.all([getBranding(scope.dataId), businessName(scope.dataId).catch(() => null)]);
      const bytes = renderOwnerStatementPdf(s, branding, { business });
      return pdfResponse({ bytes, filename: `statement-${s.period_key}-${s.owner_name}.pdf`, hash: documentHash(bytes), signed: false }, "attachment");
    }
    if (format !== "csv") return NextResponse.json({ statement: s });
    return new Response(statementCsv(s), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="statement-${s.period_key}.csv"`, "Cache-Control": "private, no-store" } });
  } catch (err) {
    return propertyErrorResponse(err, "property.owner-statements.[id].GET");
  }
}

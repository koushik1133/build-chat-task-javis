import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { acceptQuoteByStaff } from "@/lib/money/acceptance";
import { errorResponse, paramId, parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";

const Body = z.object({ note: z.string().trim().max(300).optional() }).strict();

/**
 * POST /api/quotes/[id]/accept — a person at the business records that the customer agreed (by phone, in person).
 * Follows the online acceptance path: stock is reserved and the invoice is drafted. The signed copy says it was recorded
 * by staff.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body, 4_000);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const out = await acceptQuoteByStaff(scope.dataId, id, { recordedBy: scope.email ?? "staff", note: body.data.note ?? null });
    await recordAudit(scope, { action: "update", entity: "quote", entityId: id, after: { status: "accepted", by: "staff" }, req });
    return NextResponse.json({ quote: out.quote, invoice_id: out.invoiceId, deposit_url: out.depositUrl });
  } catch (err) {
    return errorResponse(err, "quotes.id.accept.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { contractErrorResponse } from "@/lib/contracts/http";
import { createFromQuote } from "@/lib/contracts/lifecycle";
import { FromQuoteSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/contracts/from-quote { quote_id, ... } — draft contract from an accepted quote (customer, value, currency carried over). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, FromQuoteSchema, 8_192);
    if (!body.ok) return body.res;
    return NextResponse.json({ contract: await createFromQuote(scope.dataId, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return contractErrorResponse(err, "contracts.from_quote.POST");
  }
}

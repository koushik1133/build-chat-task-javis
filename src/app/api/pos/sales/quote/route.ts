import { NextResponse, type NextRequest } from "next/server";
import { parseBody, posError, posScope } from "@/lib/pos/http";
import { getRegister } from "@/lib/pos/registers";
import { priceSale, QuoteSchema } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/pos/sales/quote — server-side price of a cart (tax, vouchers, points); nothing is written. */
export async function POST(req: NextRequest) {
  try {
    const scope = await posScope(false);
    const body = await parseBody(req, QuoteSchema, 128_000);
    if (!body.ok) return body.res;
    const register = await getRegister(scope.dataId, body.data.register_id);
    if (!register) return NextResponse.json({ error: "not_found", detail: "Register not found" }, { status: 404 });
    const priced = await priceSale(scope.dataId, register, body.data);
    return NextResponse.json({ totals: priced.totals, approvals: priced.approvals, contact: priced.contact });
  } catch (err) {
    return posError(err, "pos.sales.quote.POST");
  }
}

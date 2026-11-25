import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { capabilities } from "@/lib/payments/resolve";
import { paymentErrorResponse } from "@/lib/payments/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?currency= : what this workspace's payment account can do. Any member; names no account and no key. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({});
    const c = req.nextUrl.searchParams.get("currency");
    const currency = c && /^[A-Za-z]{3}$/.test(c) ? c.toUpperCase() : null;
    return NextResponse.json({ capabilities: await capabilities(scope.dataId, currency) }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return paymentErrorResponse(err, "payments.capabilities");
  }
}

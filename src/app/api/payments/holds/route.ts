import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paymentErrorResponse } from "@/lib/payments/admin";
import { listHolds } from "@/lib/payments/holds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: payments that came in twice and wait for a decision. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing" });
    return NextResponse.json({ holds: await listHolds(scope.dataId) }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return paymentErrorResponse(err, "payments.holds.GET");
  }
}

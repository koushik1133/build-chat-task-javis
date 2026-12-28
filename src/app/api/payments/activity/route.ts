import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paymentErrorResponse } from "@/lib/payments/admin";
import { listDisputes } from "@/lib/payments/disputes";
import { listRefunds } from "@/lib/payments/refunds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: refunds and disputes, newest first. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing" });
    const [refunds, disputes] = await Promise.all([listRefunds(scope.dataId), listDisputes(scope.dataId)]);
    return NextResponse.json({ refunds, disputes }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return paymentErrorResponse(err, "payments.activity.GET");
  }
}

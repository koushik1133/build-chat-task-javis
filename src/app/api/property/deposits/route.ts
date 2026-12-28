import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { propertyErrorResponse } from "@/lib/property/http";
import { listDeposits } from "@/lib/property/deposits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deposits held. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json({ deposits: await listDeposits(scope.dataId) });
  } catch (err) {
    return propertyErrorResponse(err, "property.deposits.GET");
  }
}

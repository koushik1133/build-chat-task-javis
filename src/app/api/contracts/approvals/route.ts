import { NextResponse } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { myApprovalQueue } from "@/lib/contracts/approvals";
import { contractErrorResponse } from "@/lib/contracts/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/contracts/approvals — contracts waiting on the caller's approval. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    return NextResponse.json({ queue: await myApprovalQueue(scope.dataId, scope.userId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.approvals.queue");
  }
}

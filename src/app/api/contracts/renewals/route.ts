import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { contractErrorResponse } from "@/lib/contracts/http";
import { upcomingRenewals } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/contracts/renewals?days=90 — in-force contracts ending inside the window, soonest first. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const raw = Number(new URL(req.url).searchParams.get("days") ?? "90");
    const days = Number.isFinite(raw) ? Math.min(Math.max(Math.floor(raw), 1), 730) : 90;
    return NextResponse.json({ days, renewals: await upcomingRenewals(scope.dataId, days) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.renewals.GET");
  }
}

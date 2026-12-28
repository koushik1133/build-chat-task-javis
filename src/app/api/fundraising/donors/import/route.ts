import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { importLegacyDonors, refreshAllDonors } from "@/lib/fundraising/donors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/fundraising/donors/import — bring Non-profit pack donors in as legacy giving, then refresh segments. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const r = await importLegacyDonors(scope.dataId);
    const refreshed = await refreshAllDonors(scope.dataId);
    await recordAudit(scope, { action: "fund_donor.import_legacy", entity: "fund_donor", entityId: null, after: { ...r, refreshed }, req });
    return NextResponse.json({ ...r, refreshed });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.donors.import");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import { runDepreciation } from "@/lib/assets/assets";
import { previousPeriodKey } from "@/lib/assets/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RunSchema = z.object({ period_key: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }).strict();

/** POST /api/assets/depreciation { period_key?: "YYYY-MM" } — post a month (default: last month). Idempotent. */
export async function POST(req: NextRequest) {
  const g = await mfgGuard(req, { edit: true, bucket: "asset.depr", limit: 10 });
  if (!g.ok) return g.res;
  try {
    const body = await parseBody(req, RunSchema);
    if (!body.ok) return body.res;
    const out = await runDepreciation(g.scope.dataId, body.data.period_key ?? previousPeriodKey());
    void recordAudit({ dataId: g.scope.dataId, userId: g.scope.userId }, { action: "asset.depreciation_run", entity: "asset", after: { period_key: out.period_key, posted: out.posted.length }, req });
    return NextResponse.json(out);
  } catch (err) {
    return mfgErrorResponse(err, "assets.depreciation.POST");
  }
}

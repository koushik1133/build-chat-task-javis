import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse, requireOwnerAdmin } from "@/lib/ledger/http";
import { closeChecklist, closePeriod, periodOverview, reopenPeriod } from "@/lib/ledger/periods";
import { isPeriodKey } from "@/lib/ledger/types";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?period=YYYY-MM — periods with status; with `period` also that month's close checklist. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const period = req.nextUrl.searchParams.get("period");
    const [periods, checklist] = await Promise.all([periodOverview(scope.dataId), period && isPeriodKey(period) ? closeChecklist(scope.dataId, period) : Promise.resolve(null)]);
    return NextResponse.json({ periods, checklist });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.periods.GET");
  }
}

const Body = z.object({ period_key: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), action: z.enum(["close", "reopen"]), force: z.boolean().optional() }).strict();

/** POST { period_key, action: "close" | "reopen", force? } — owner/admin only. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const denied = requireOwnerAdmin(scope.role);
    if (denied) return denied;
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    if (body.data.action === "reopen") {
      const period = await reopenPeriod(scope.dataId, body.data.period_key);
      void recordAudit(scope, { action: "ledger.period_reopened", entity: "ledger_period", entityId: body.data.period_key, req });
      return NextResponse.json({ period });
    }
    const out = await closePeriod(scope.dataId, body.data.period_key, scope.userId, { force: body.data.force });
    void recordAudit(scope, { action: "ledger.period_closed", entity: "ledger_period", entityId: body.data.period_key, after: { forced: Boolean(body.data.force), ready: out.checklist.ready }, req });
    return NextResponse.json(out);
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.periods.POST");
  }
}

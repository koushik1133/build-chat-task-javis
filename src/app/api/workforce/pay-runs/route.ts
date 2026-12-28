import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ownerAdminOnly } from "@/lib/timeclock/http";
import { createPayRun, listPayRuns, PayRunInputSchema } from "@/lib/workforce/pay-runs";
import { workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?status= — pay runs, owners and admins only (they show everyone's pay). */
export async function GET(req: NextRequest) {
  const s = await workforceScope(req, false);
  if (!s.ok) return s.res;
  const denied = ownerAdminOnly(s.scope);
  if (denied) return denied;
  try {
    return NextResponse.json({ runs: await listPayRuns(s.scope.dataId, { status: req.nextUrl.searchParams.get("status") }) });
  } catch (err) {
    return workforceError(err, "pay-runs.GET");
  }
}

/** POST { from, to, pay_date?, note? } — draft from the current hours. */
export async function POST(req: NextRequest) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  const denied = ownerAdminOnly(s.scope);
  if (denied) return denied;
  const body = await parseBody(req, PayRunInputSchema, 4_096);
  if (!body.ok) return body.res;
  try {
    const out = await createPayRun(s.scope.dataId, body.data, s.scope.userId);
    void recordAudit(s.scope, { action: "create", entity: "pay_run", entityId: out.run.id, after: { from: out.run.period_from, to: out.run.period_to, totals: out.run.totals }, req }).catch(() => undefined);
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    return workforceError(err, "pay-runs.POST");
  }
}

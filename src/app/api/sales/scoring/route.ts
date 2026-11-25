import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { salesError, salesScope } from "@/lib/sales/http";
import { orgIdsBelong } from "@/lib/sales/refs";
import { ensureRules, listScores, markStale, runLeadScoring } from "@/lib/sales/scoring";
import { getScoringSettings, saveScoringSettings } from "@/lib/sales/settings";
import { ScoringSettingsSchema, type ScoreBand } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const band = new URL(req.url).searchParams.get("band");
    const [settings, rules, leads] = await Promise.all([
      getScoringSettings(s.scope.dataId),
      ensureRules(s.scope.dataId),
      listScores(s.scope.dataId, { band: band === "cold" || band === "warm" || band === "qualified" ? (band as ScoreBand) : null, limit: 200 }),
    ]);
    return NextResponse.json({ settings, rules, leads });
  } catch (err) {
    return salesError(err, "sales.scoring.GET");
  }
}

export async function PUT(req: NextRequest) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, ScoringSettingsSchema);
  if (!body.ok) return body.res;
  try {
    for (const m of body.data.pool) {
      const problem = await orgIdsBelong(s.scope.dataId, { memberId: m });
      if (problem) return NextResponse.json({ error: "invalid_body", detail: problem }, { status: 400 });
    }
    const settings = await saveScoringSettings(s.scope.dataId, body.data);
    await markStale(s.scope.dataId);
    void recordAudit(s.scope, { action: "scoring.settings", entity: "sales_settings", entityId: "scoring", after: settings, req });
    // Show a first page of scores straight away; the sweep does the rest.
    if (settings.enabled) await runLeadScoring(100, { only: s.scope.dataId });
    return NextResponse.json({ settings, leads: await listScores(s.scope.dataId, { limit: 200 }) });
  } catch (err) {
    return salesError(err, "sales.scoring.PUT");
  }
}

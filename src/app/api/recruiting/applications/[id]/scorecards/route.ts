import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { applicationAccess } from "@/lib/recruiting/access";
import { listScorecardView, saveScorecard, ScorecardInputSchema } from "@/lib/recruiting/scorecards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — scorecards visible to the caller (blind until they submit their own). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const access = await applicationAccess(s.scope, await paramId(ctx));
    return NextResponse.json(await listScorecardView(s.scope.dataId, access.app.id, { userId: s.scope.userId, seeAll: access.seeAllScorecards }));
  } catch (err) {
    return hrError(err, "recruiting.scorecards.GET");
  }
}

/** POST — save or submit the caller's scorecard ({ submit: true } locks it). */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, ScorecardInputSchema);
  if (!body.ok) return body.res;
  try {
    const access = await applicationAccess(s.scope, await paramId(ctx));
    const scorecard = await saveScorecard(s.scope.dataId, access.app.id, { userId: s.scope.userId, canManage: access.canManage }, body.data);
    return NextResponse.json({ scorecard, view: await listScorecardView(s.scope.dataId, access.app.id, { userId: s.scope.userId, seeAll: access.seeAllScorecards }) });
  } catch (err) {
    return hrError(err, "recruiting.scorecards.POST");
  }
}

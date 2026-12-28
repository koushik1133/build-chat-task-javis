import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { moveStage, MoveStageSchema } from "@/lib/recruiting/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/recruiting/applications/[id]/stage — { stage, reason?, note?, notify? }. Rejections need a reason; "hired" only via /hire. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, MoveStageSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ application: await moveStage(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId) });
  } catch (err) {
    return hrError(err, "recruiting.stage.POST");
  }
}

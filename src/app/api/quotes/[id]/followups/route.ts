import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { errorResponse, paramId, parseBody } from "@/lib/money/http";
import { setFollowupsStopped } from "@/lib/money/quote-followups";
import { isUuid } from "@/lib/uuid";

export const runtime = "nodejs";

const Body = z.object({ stopped: z.boolean() }).strict();

/** POST /api/quotes/[id]/followups { stopped } — stop or resume the automatic follow-up emails on one quote. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body, 1_000);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    if (!isUuid(id) || !(await setFollowupsStopped(scope.dataId, id, body.data.stopped))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    await recordAudit(scope, { action: "update", entity: "quote", entityId: id, after: { followups_stopped: body.data.stopped }, req });
    return NextResponse.json({ ok: true, stopped: body.data.stopped });
  } catch (err) {
    return errorResponse(err, "quotes.id.followups.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { MAX_REPLY, approveReply, saveAiDraft, saveDraft } from "@/lib/reputation/replies";
import { reputationError } from "@/lib/reputation/errors";
import { ReviewPatchSchema, getReview, updateReview } from "@/lib/reputation/reviews";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const review = await getReview(scope.dataId, await paramId(ctx));
    return review ? NextResponse.json({ review }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return reputationError(err, "reputation.review.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, ReviewPatchSchema);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const review = await updateReview(scope.dataId, id, body.data);
    await recordAudit(scope, { action: "review.update", entity: "review", entityId: id, after: body.data, req });
    return NextResponse.json({ review });
  } catch (err) {
    return reputationError(err, "reputation.review.PATCH");
  }
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("draft") }).strict(),
  z.object({ action: z.literal("save"), text: z.string().max(MAX_REPLY) }).strict(),
  z.object({ action: z.literal("approve"), text: z.string().trim().min(2).max(MAX_REPLY) }).strict(),
]);

/** POST { action: draft | save | approve }. Only approve publishes, and only the text the person sent. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, Action);
    if (!body.ok) return body.res;
    const id = await paramId(ctx);
    const a = body.data;
    if (a.action === "draft" && !(await rateLimitAsync(`review-draft:${scope.dataId}`, 30, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const review = a.action === "draft" ? await saveAiDraft(scope.dataId, id) : a.action === "save" ? await saveDraft(scope.dataId, id, a.text) : await approveReply(scope.dataId, id, a.text, scope.userId);
    await recordAudit(scope, { action: `review.reply_${a.action}`, entity: "review", entityId: id, after: a.action === "approve" ? { text: a.text } : undefined, req });
    return NextResponse.json({ review });
  } catch (err) {
    return reputationError(err, "reputation.review.POST");
  }
}

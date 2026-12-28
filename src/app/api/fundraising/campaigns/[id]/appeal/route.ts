import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId, parseBody } from "@/lib/money/http";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { assertAiRate } from "@/lib/llm/limits";
import { AppealInputSchema, draftAppeal } from "@/lib/fundraising/appeal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = AppealInputSchema.omit({ campaign_id: true });

/** POST /api/fundraising/campaigns/[id]/appeal — AI draft of an appeal (nothing is sent or saved). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Body, 8_000);
    if (!body.ok) return body.res;
    await assertAiRate(scope.dataId);
    const draft = await draftAppeal(scope.dataId, { ...body.data, campaign_id: id });
    return NextResponse.json({ draft });
  } catch (err) {
    if (err instanceof Error && err.name === "LlmNotConfiguredError") return NextResponse.json({ error: "llm_unavailable", detail: err.message }, { status: 503 });
    if (err instanceof Error && err.name === "LlmRateLimitedError") return NextResponse.json({ error: "rate_limited", detail: err.message }, { status: 429 });
    if (err instanceof Error && (err.name === "LlmBudgetExceededError" || err.name === "InsufficientCreditsError")) return NextResponse.json({ error: "ai_budget", detail: err.message }, { status: 402 });
    return fundErrorResponse(err, "fundraising.appeal.POST");
  }
}

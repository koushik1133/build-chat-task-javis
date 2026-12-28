import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { rateLimitAsync } from "@/lib/request-limits";
import { parseBody } from "@/lib/money/http";
import { isLlmConfigured } from "@/lib/llm/providers";
import { riskReview } from "@/lib/contracts/ai";
import { contractErrorResponse } from "@/lib/contracts/http";
import { RiskRequestSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/** POST { save_notes? } — flag clauses outside the library's fallback positions (AI when configured, library checks always). */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    if (!(await rateLimitAsync(`contracts:risk:${scope.userId}`, 10, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, RiskRequestSchema, 1_024);
    if (!body.ok) return body.res;
    return NextResponse.json(await riskReview(scope.dataId, id, { saveNotes: body.data.save_notes ?? false, useAi: isLlmConfigured(), actorId: scope.userId }));
  } catch (err) {
    return contractErrorResponse(err, "contracts.risk.POST");
  }
}

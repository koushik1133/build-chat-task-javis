import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { rateLimitAsync } from "@/lib/request-limits";
import { parseBody } from "@/lib/money/http";
import { isLlmConfigured } from "@/lib/llm/providers";
import { extractTerms } from "@/lib/contracts/ai";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ExtractRequestSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/contracts/extract { text | attachment_id } — suggest contract
 * fields, obligations and notable clauses from third-party paper. Nothing is
 * saved: the UI shows the suggestions for confirmation.
 */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    if (!isLlmConfigured()) return NextResponse.json({ error: "llm_unavailable", detail: "No AI provider is configured. Add a model key under Settings → AI." }, { status: 503 });
    if (!(await rateLimitAsync(`contracts:extract:${scope.userId}`, 10, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, ExtractRequestSchema, 400_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ suggestions: await extractTerms(scope.dataId, { text: body.data.text, attachment_id: body.data.attachment_id }, (area) => scope.can(area)) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.extract.POST");
  }
}

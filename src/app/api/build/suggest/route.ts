import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { llmNotConfiguredResponse } from "@/lib/llm-response";
import { NICHE_FEATURES_SYS, FEATURE_SUGGESTIONS_SYS } from "@/lib/build-prompts";
import { getCategory } from "@/lib/build-categories";
import { queryOne } from "@/lib/dsql";
import { parseModelJson } from "@/lib/model-json";
import { rateLimitAsync } from "@/lib/request-limits";
import { askJson } from "@/lib/studio/ai";
import { ideasFor } from "@/lib/studio/advice";
import { collectBusinessData } from "@/lib/studio/business-data";
import { parseStoredSpec } from "@/lib/studio/spec";

export const runtime = "nodejs";
export const maxDuration = 30;

const Body = z.object({ siteId: z.string().uuid() });

type Plan = {
  category?: string;
  themeId?: string;
  niche?: string;
  answers?: Record<string, string>;
  freeText?: string;
};

export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "bad request" }, { status: 400 });

  const site = await queryOne<{ plan: string | null; title: string; persona: string | null; spec: string | null }>(
    "SELECT plan, title, persona, spec FROM sites WHERE id = $1 AND user_id = $2",
    [parsed.data.siteId, scope.dataId]
  );
  if (!site) return NextResponse.json({ error: "site not found" }, { status: 404 });

  // A built site is compared with what the workspace actually offers: exact, and free.
  const spec = parseStoredSpec(site.spec);
  if (spec) return NextResponse.json({ headline: "Ideas for your site", features: ideasFor(spec, await collectBusinessData(scope.dataId)) });

  // Only an older site reaches a model, so only it is counted.
  if (!(await rateLimitAsync(`studio:advice:${scope.dataId}`, 30, 60 * 60 * 1000)).allowed) {
    return NextResponse.json({ error: "Ideas were asked for many times in the last hour. Try again later." }, { status: 429 });
  }

  // plan is stored as JSON text in DSQL
  const plan: Plan = parseModelJson<Plan>(site.plan) ?? {};
  const categoryId = plan.category ?? site.persona ?? "other";
  const category = getCategory(categoryId);

  if (!category) {
    const brief = `Persona: ${site.persona ?? "unknown"}\nTitle: ${site.title}\nPlan: ${JSON.stringify(plan)}`;
    let result: { features: { title: string; why: string }[] } | null = null;
    try {
      result = await askJson<{ features: { title: string; why: string }[] }>(
        scope.dataId,
        [{ role: "system", content: FEATURE_SUGGESTIONS_SYS }, { role: "user", content: brief.slice(0, 8000) }],
        `{"features":[{"title":string,"why":string}]}`
      );
    } catch (err) {
      const notConfigured = llmNotConfiguredResponse(err);
      if (notConfigured) return notConfigured;
      return NextResponse.json({ headline: "Suggested features", features: [] });
    }
    return NextResponse.json({ headline: "Suggested features for your site", features: result?.features ?? [] });
  }

  const niche = plan.niche || plan.answers?.goal || site.title || category.label;
  const userAnswers = plan.answers
    ? Object.entries(plan.answers).map(([k, v]) => `- ${k}: ${v}`).join("\n")
    : "(no extra answers)";

  const briefForLLM = [
    `CATEGORY: ${category.id} (${category.label})`,
    `NICHE (specific business / focus): ${niche}`,
    "",
    "USER ANSWERS:",
    userAnswers,
    "",
    "CURATED TOP FEATURES:",
    ...category.topFeatures.map((f, i) => `${i + 1}. ${f.title} — ${f.why}`),
  ].join("\n");

  let result: { headline: string; features: { title: string; why: string }[] } | null = null;
  try {
    result = await askJson<{ headline: string; features: { title: string; why: string }[] }>(
      scope.dataId,
      [{ role: "system", content: NICHE_FEATURES_SYS }, { role: "user", content: briefForLLM.slice(0, 8000) }],
      `{"headline":string,"features":[{"title":string,"why":string}]}`
    );
  } catch (err) {
    const notConfigured = llmNotConfiguredResponse(err);
    if (notConfigured) return notConfigured;
    return NextResponse.json({
      headline: `Used by top ${category.label.toLowerCase()} websites today`,
      features: category.topFeatures,
    });
  }

  return NextResponse.json({
    headline: result?.headline || `Used by top ${category.label.toLowerCase()} websites today`,
    features: result?.features ?? category.topFeatures,
  });
}

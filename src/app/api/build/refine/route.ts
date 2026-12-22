import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { SITE_REFINE_SYS } from "@/lib/build-prompts";
import { llmErrorResponse } from "@/lib/llm-response";
import { isLlmConfigured } from "@/lib/llm";
import { meteredComplete } from "@/lib/llm/metering";
import { rateLimitAsync } from "@/lib/request-limits";
import { collectBusinessData } from "@/lib/studio/business-data";
import { refineSpec } from "@/lib/studio/generate";
import { parseStoredSpec } from "@/lib/studio/spec";
import { keepWidget, ownSite, renderStored, saveVersion, type SiteRow } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 90;

/** Beyond this an older page cannot be sent to a model whole, and a partial page would replace the whole one. */
const LEGACY_MAX_CHARS = 24_000;

const Body = z.object({
  siteId: z.string().uuid(),
  instruction: z.string().trim().min(1).max(800),
  source: z.enum(["refine", "feature", "manual"]).default("refine"),
});
type Input = z.infer<typeof Body>;

export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Describe the change in up to 800 characters." }, { status: 400 });

  if (!(await rateLimitAsync(`studio:refine:${scope.dataId}`, 60, 60 * 60 * 1000)).allowed) {
    return NextResponse.json({ error: "Many changes were asked for in the last hour. Try again later." }, { status: 429 });
  }

  try {
    const site = await ownSite(parsed.data.siteId, scope.dataId);
    if (!site) return NextResponse.json({ error: "This site could not be found." }, { status: 404 });
    const spec = parseStoredSpec(site.spec);
    if (!spec) return await refineLegacy(site, parsed.data, scope.dataId);

    const data = await collectBusinessData(scope.dataId);
    const result = await refineSpec(scope.dataId, spec, parsed.data.instruction, data);
    if (result.changed) {
      const html = keepWidget(site.html, renderStored(result.spec, data, site.id), site.id);
      await saveVersion({ siteId: site.id, userId: scope.dataId, html, spec: result.spec, source: parsed.data.source, prompt: parsed.data.instruction });
    }
    return NextResponse.json({ ok: true, changed: result.changed, notice: result.notice });
  } catch (err) {
    const mapped = llmErrorResponse(err);
    if (mapped) return mapped;
    console.error("[studio] refine failed:", err);
    return NextResponse.json({ error: "The change could not be made. Your site is as it was." }, { status: 502 });
  }
}

/** Sites made before the current builder are free-form HTML, so only a model can change them. */
async function refineLegacy(site: SiteRow, input: Input, userId: string) {
  if (!isLlmConfigured()) {
    return NextResponse.json({ error: "Changing this older site by chat needs AI, which is not set up. You can rebuild it with the new builder instead.", code: "llm_not_configured" }, { status: 503 });
  }
  if (site.html.length > LEGACY_MAX_CHARS) {
    return NextResponse.json({ error: "This older page is too large to change by chat. Rebuild it with the new builder to keep editing.", code: "legacy_site" }, { status: 409 });
  }
  const reply = await meteredComplete(
    userId,
    "generate",
    [
      { role: "system", content: SITE_REFINE_SYS },
      { role: "user", content: `User instruction:\n${input.instruction}\n\nCurrent HTML:\n${site.html}` },
    ],
    { maxTokens: 8000, timeoutMs: 80_000 },
  );
  const cleaned = reply.replace(/^\s*```(?:html)?\s*/i, "").replace(/```\s*$/i, "").trim();
  // A reply cut off part way must never replace a whole page.
  if (!/^<!doctype html/i.test(cleaned) || !/<\/html>\s*$/i.test(cleaned)) {
    return NextResponse.json({ error: "The AI reply was incomplete, so your site was left as it was." }, { status: 502 });
  }
  const html = keepWidget(site.html, cleaned, site.id);
  await saveVersion({ siteId: site.id, userId, html, spec: null, source: input.source, prompt: input.instruction });
  return NextResponse.json({ ok: true, changed: true });
}

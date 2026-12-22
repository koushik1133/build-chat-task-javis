import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { collectBusinessData } from "@/lib/studio/business-data";
import { SiteSpecSchema } from "@/lib/studio/spec";
import { keepWidget, ownSite, renderStored, saveVersion } from "@/lib/studio/store";

export const runtime = "nodejs";

const Body = z.object({
  siteId: z.string().uuid(),
  spec: z.unknown().optional(),
  /** Older free-form sites only. */
  html: z.string().min(20).max(500_000).optional(),
});

export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success || (parsed.data.spec === undefined) === (parsed.data.html === undefined)) {
    return NextResponse.json({ error: "Nothing to save was sent." }, { status: 400 });
  }
  const { siteId, html } = parsed.data;

  try {
    const site = await ownSite(siteId, scope.dataId);
    if (!site) return NextResponse.json({ error: "This site could not be found." }, { status: 404 });

    if (html !== undefined) {
      // A built site's page comes only from its spec, so hand-sent HTML can never be published through it.
      if (site.spec) return NextResponse.json({ error: "Edit this site with the editor; it does not accept HTML." }, { status: 409 });
      if (!/^\s*<!doctype html/i.test(html)) return NextResponse.json({ error: "That is not a web page." }, { status: 400 });
      await saveVersion({ siteId: site.id, userId: scope.dataId, html, spec: null, source: "manual", prompt: "Edited text" });
      return NextResponse.json({ ok: true });
    }

    const spec = SiteSpecSchema.safeParse(parsed.data.spec);
    if (!spec.success) {
      const issue = spec.error.issues[0];
      return NextResponse.json({ error: `Not saved. Check ${issue.path.join(" > ") || "the page"}: ${issue.message}` }, { status: 400 });
    }
    const data = await collectBusinessData(scope.dataId);
    const rendered = keepWidget(site.html, renderStored(spec.data, data, site.id), site.id);
    await saveVersion({ siteId: site.id, userId: scope.dataId, html: rendered, spec: spec.data, source: "manual", prompt: "Edited" });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[studio] save failed:", err);
    return NextResponse.json({ error: "The site could not be saved. Try again." }, { status: 500 });
  }
}

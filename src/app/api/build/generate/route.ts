import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { query } from "@/lib/dsql";
import { rateLimitAsync } from "@/lib/request-limits";
import { collectBusinessData } from "@/lib/studio/business-data";
import { generateSpec } from "@/lib/studio/generate";
import { ART_DIRECTION_IDS } from "@/lib/studio/spec";
import { addRevision, keepWidget, ownSite, renderStored, saveVersion } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 90;

const Body = z.object({
  /** Given when an older site is being rebuilt: the new design becomes its next version. */
  siteId: z.string().uuid().optional(),
  artDirection: z.enum(ART_DIRECTION_IDS).optional(),
  notes: z.string().max(4000).optional(),
  includeTeam: z.boolean().optional(),
});

export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "That request was not understood. Reload the page and try again." }, { status: 400 });
  const { siteId: rebuildId, ...options } = parsed.data;

  if (!(await rateLimitAsync(`studio:generate:${scope.dataId}`, 20, 60 * 60 * 1000)).allowed) {
    return NextResponse.json({ error: "Many sites were created in the last hour. Try again later." }, { status: 429 });
  }

  try {
    const existing = rebuildId ? await ownSite(rebuildId, scope.dataId) : null;
    if (rebuildId && !existing) return NextResponse.json({ error: "This site could not be found." }, { status: 404 });

    const data = await collectBusinessData(scope.dataId);
    const { spec, ai, notice } = await generateSpec(scope.dataId, data, options);
    const siteId = existing?.id ?? crypto.randomUUID();
    const html = keepWidget(existing?.html, renderStored(spec, data, siteId), siteId);
    const version = { siteId, userId: scope.dataId, html, spec, prompt: options.notes?.trim() || (existing ? "Rebuilt with the new builder" : "First version") };

    if (existing) {
      await saveVersion({ ...version, source: "refine" });
    } else {
      await query(
        `INSERT INTO sites (id, user_id, title, persona, plan, html, spec) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [siteId, scope.dataId, spec.meta.name, spec.brand.artDirection, JSON.stringify(options), html, JSON.stringify(spec)],
      );
      await addRevision({ ...version, source: "initial" });
    }

    void recordAudit(scope, { action: existing ? "site.rebuilt" : "site.created", entity: "site", entityId: siteId, req }).catch(() => undefined);
    return NextResponse.json({ siteId, ai, notice });
  } catch (err) {
    console.error("[studio] generate failed:", err);
    return NextResponse.json({ error: "The site could not be created. Try again." }, { status: 500 });
  }
}

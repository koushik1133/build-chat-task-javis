import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { queryOne, query } from "@/lib/dsql";
import { parseStoredSpec } from "@/lib/studio/spec";
import { keepWidget, ownSite } from "@/lib/studio/store";

export const runtime = "nodejs";

const Body = z.object({ revisionId: z.string().uuid() });

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const { id } = await ctx.params;
  const { revisionId } = parsed.data;

  try {
    const site = await ownSite(id, scope.dataId);
    if (!site) return NextResponse.json({ error: "This site could not be found." }, { status: 404 });

    // Verify revision belongs to this site (application-layer integrity)
    const rev = await queryOne<{ html: string; spec: string | null; site_id: string }>(
      "SELECT html, spec, site_id FROM site_revisions WHERE id = $1 AND user_id = $2",
      [revisionId, scope.dataId]
    );
    if (!rev || rev.site_id !== site.id) {
      return NextResponse.json({ error: "That version could not be found." }, { status: 404 });
    }

    const html = keepWidget(site.html, rev.html, site.id);
    const spec = parseStoredSpec(rev.spec);
    await query("UPDATE sites SET html = $1, spec = $2, title = COALESCE($3, title), updated_at = NOW() WHERE id = $4 AND user_id = $5", [
      html,
      spec ? rev.spec : null,
      spec?.meta.name ?? null,
      site.id,
      scope.dataId,
    ]);
    return NextResponse.json({ ok: true, html });
  } catch (err) {
    console.error("[studio] revert failed:", err);
    return NextResponse.json({ error: "That version could not be restored. Try again." }, { status: 500 });
  }
}

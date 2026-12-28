import { NextResponse } from "next/server";
import { isUuid } from "@/lib/uuid";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { queryOne, query } from "@/lib/dsql";
import { parseModelJson } from "@/lib/model-json";
import { parseStoredSpec } from "@/lib/studio/spec";

export const runtime = "nodejs";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const site = await queryOne(
    `SELECT id, title, persona, plan, html, spec, published_slug, published_at, updated_at
     FROM sites
     WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [id, scope.dataId]
  );
  if (!site) return NextResponse.json({ error: "not found" }, { status: 404 });

  // plan and spec are stored as TEXT in DSQL. An unreadable spec is treated as an older free-form site.
  return NextResponse.json({
    site: {
      ...site,
      plan: parseModelJson(site.plan as string | null),
      spec: parseStoredSpec(site.spec as string | null),
    },
  });
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    // Versions first: if this stops half way, the site is still listed and can be deleted again.
    await query("DELETE FROM site_revisions WHERE site_id = $1 AND user_id = $2", [id, scope.dataId]);
    await query("DELETE FROM sites WHERE id = $1 AND user_id = $2", [id, scope.dataId]);
  } catch (err) {
    console.error("[sites] delete failed:", err);
    return NextResponse.json({ error: "The site could not be deleted. Try again." }, { status: 500 });
  }
  // Messages visitors sent stay: they are the business's enquiries.
  return NextResponse.json({ ok: true });
}

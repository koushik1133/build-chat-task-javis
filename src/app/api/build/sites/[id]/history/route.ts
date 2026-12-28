import { NextResponse } from "next/server";
import { isUuid } from "@/lib/uuid";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { query, queryOne } from "@/lib/dsql";

export const runtime = "nodejs";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Application-layer ownership check (no FK / RLS in DSQL)
  const site = await queryOne("SELECT id FROM sites WHERE id = $1 AND user_id = $2", [id, scope.dataId]);
  if (!site) return NextResponse.json({ error: "not found" }, { status: 404 });

  const revisions = await query(
    `SELECT id, source, prompt, created_at
     FROM site_revisions
     WHERE site_id = $1
     ORDER BY created_at ASC`,
    [id]
  );

  return NextResponse.json({ revisions });
}

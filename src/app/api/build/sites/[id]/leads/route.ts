import { NextResponse } from "next/server";
import { isUuid } from "@/lib/uuid";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { query, queryOne } from "@/lib/dsql";
import { parseModelJson } from "@/lib/model-json";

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

  // Application-layer ownership check
  const site = await queryOne("SELECT id FROM sites WHERE id = $1 AND user_id = $2", [id, scope.dataId]);
  if (!site) return NextResponse.json({ error: "not found" }, { status: 404 });

  const rows = await query(
    `SELECT id, data, created_at
     FROM site_leads
     WHERE site_id = $1
     ORDER BY created_at DESC
     LIMIT 500`,
    [id]
  );

  // data is stored as JSON text — parse it back
  const leads = rows.map((r) => ({
    id: r.id,
    created_at: r.created_at,
    // One unreadable row must not hide every other message.
    data: parseModelJson<Record<string, unknown>>(r.data as string | null) ?? {},
  }));

  return NextResponse.json({ leads });
}

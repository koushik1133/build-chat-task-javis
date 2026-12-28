import { NextResponse } from "next/server";
import { isUuid } from "@/lib/uuid";
import { queryOne } from "@/lib/dsql";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { getPageViews } from "@/lib/dynamodb";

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

  // Sites live in the app database (no foreign keys or row rules there, so ownership is checked here).
  const site = await queryOne("SELECT id FROM sites WHERE id = $1 AND user_id = $2", [id, scope.dataId]);
  if (!site) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Page-view events live in DynamoDB (high-throughput time-series store)
  const views = await getPageViews(id, 200).catch(() => []);
  const analytics = views.map((v) => ({
    id: v.evtId,
    path: v.path,
    user_agent: v.userAgent,
    created_at: v.createdAt,
  }));

  return NextResponse.json({ analytics });
}

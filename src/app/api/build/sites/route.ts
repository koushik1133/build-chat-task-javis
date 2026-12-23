import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { query } from "@/lib/dsql";

export const runtime = "nodejs";

export async function GET() {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const sites = await query(
      `SELECT id, title, persona, created_at, updated_at, published_slug
       FROM sites
       WHERE user_id = $1 AND deleted_at IS NULL
       ORDER BY updated_at DESC
       LIMIT 50`,
      [scope.dataId]
    );
    return NextResponse.json({ sites });
  } catch (err) {
    // An empty list would tell the owner they have no sites.
    console.error("[sites] list failed:", err);
    return NextResponse.json({ error: "Your sites could not be loaded. Try again." }, { status: 500 });
  }
}

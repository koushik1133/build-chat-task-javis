import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { query } from "@/lib/dsql";
import { countPosts, type PostRow } from "@/lib/social/stats";

/**
 * GET /api/social/analytics
 * Counts of the posts kept here. Views and reactions are not read from the social networks, so none are reported:
 * a made-up figure would be taken for a real one.
 */
export async function GET() {
  let scope;
  try { scope = await requireScope({ area: "social", edit: false }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const posts = await query<PostRow>("SELECT platform, status FROM social_posts WHERE user_id = $1 ORDER BY created_at ASC", [scope.dataId]);
  return NextResponse.json(countPosts(posts));
}

import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { query, queryOne } from "@/lib/dsql";

/** While a post is on its way to the network nothing may change it: a post put back to scheduled would go out twice. */
const NOT_PUBLISHING = "COALESCE(status, '') <> 'publishing'";
/** Nor may a post that is already out go back in the queue, for example from a page opened before it went out. */
const NOT_PUBLISHED = "COALESCE(status, '') <> 'published'";

/** Why a statement above changed nothing; null when there is no such post. */
async function refusedResponse(userId: string, id: string): Promise<NextResponse | null> {
  const post = await queryOne<{ status: string | null }>("SELECT status FROM social_posts WHERE id = $1 AND user_id = $2", [id, userId]);
  if (!post) return null;
  if (post.status === "published") return NextResponse.json({ error: "This post has already been published.", code: "published" }, { status: 409 });
  return NextResponse.json({ error: "This post is being published right now. Try again in a minute.", code: "publishing" }, { status: 409 });
}

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Params) {
  let scope;
  try { scope = await requireScope({ area: "social", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }
  const userId = scope.dataId;
  const { id } = await params;

  const rawBody = await req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  const body = rawBody;
  const allowed = ["status", "caption", "image_url", "hashtags", "scheduled_at", "notes"];
  const fields = Object.keys(body).filter(k => allowed.includes(k));
  if (fields.length === 0) return NextResponse.json({ error: "No valid fields" }, { status: 400 });

  if (body.status === "publishing") return NextResponse.json({ error: "Only the publisher can set this status" }, { status: 400 });

  // When status=published, also set published_at via SQL NOW()
  const extraFields: string[] = [];
  if (body.status === "published" && !body.published_at) {
    extraFields.push("published_at = NOW()");
  }

  const setClauses = [
    ...fields.map((f, i) => `${f} = $${i + 3}`),
    "updated_at = NOW()",
    ...extraFields,
  ].join(", ");

  const values = [userId, id, ...fields.map((f: string) => (body as Record<string, unknown>)[f])];

  const guard = fields.includes("status") && body.status !== "published" ? `${NOT_PUBLISHING} AND ${NOT_PUBLISHED}` : NOT_PUBLISHING;
  const [post] = await query(
    `UPDATE social_posts SET ${setClauses} WHERE user_id = $1 AND id = $2 AND ${guard} RETURNING *`,
    values
  );

  if (!post) {
    const refused = await refusedResponse(userId, id);
    return refused ?? NextResponse.json({ error: "This post no longer exists. Refresh the page.", code: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ post });
}

export async function DELETE(_req: Request, { params }: Params) {
  let scope;
  try { scope = await requireScope({ area: "social", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }
  const userId = scope.dataId;
  const { id } = await params;

  const deleted = await query(`DELETE FROM social_posts WHERE id = $1 AND user_id = $2 AND ${NOT_PUBLISHING} RETURNING id`, [id, userId]);
  if (deleted.length === 0) {
    const refused = await refusedResponse(userId, id);
    if (refused) return refused;
  }
  return NextResponse.json({ success: true });
}

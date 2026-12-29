import { NextResponse, type NextRequest } from "next/server";
import { parseBody } from "@/lib/money/http";
import { paramId, projectError, projectScope } from "@/lib/projects/http";
import { addComment, commentActor, CommentInputSchema, listComments } from "@/lib/tasks/comments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/tasks/[id]/comments — oldest first. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const s = await projectScope(req, false);
  if (!s.ok) return s.res;
  try {
    const who = commentActor(s.scope);
    return NextResponse.json({ comments: await listComments(s.scope.dataId, await paramId(ctx), who), can_comment: who.canEdit });
  } catch (err) {
    return projectError(err, "tasks.comments.list");
  }
}

/** POST /api/tasks/[id]/comments — {body}. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await projectScope(req, true);
  if (!s.ok) return s.res;
  const parsed = await parseBody(req, CommentInputSchema, 32_768);
  if (!parsed.ok) return parsed.res;
  try {
    const comment = await addComment(s.scope.dataId, await paramId(ctx), parsed.data.body, commentActor(s.scope));
    return NextResponse.json({ comment }, { status: 201 });
  } catch (err) {
    return projectError(err, "tasks.comments.create");
  }
}

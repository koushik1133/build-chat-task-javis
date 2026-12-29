import { NextResponse, type NextRequest } from "next/server";
import { projectError, projectScope } from "@/lib/projects/http";
import { commentActor, deleteComment } from "@/lib/tasks/comments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/tasks/[id]/comments/[commentId] — the author, or an owner or admin. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string; commentId: string }> }) {
  const s = await projectScope(req, true);
  if (!s.ok) return s.res;
  try {
    const { id, commentId } = await ctx.params;
    const result = await deleteComment(s.scope.dataId, id, commentId.slice(0, 100), commentActor(s.scope));
    if (result === "forbidden") return NextResponse.json({ error: "forbidden", detail: "Only the person who wrote it, an owner or an admin can delete this comment." }, { status: 403 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return projectError(err, "tasks.comments.delete");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { SavedReplyPatchSchema, errorResponse, parseBody } from "@/lib/helpdesk/http";
import { deleteSavedReply, updateSavedReply } from "@/lib/helpdesk/saved-replies";
import { isUuid } from "@/lib/uuid";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });

/** PATCH /api/helpdesk/saved-replies/[id]: { title?, body? } */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "helpdesk", edit: true });
    const { id } = await ctx.params;
    if (!isUuid(id)) return notFound();
    const body = await parseBody(req, SavedReplyPatchSchema);
    if (!body.ok) return body.res;
    const reply = await updateSavedReply(scope.dataId, id, body.data);
    return reply ? NextResponse.json({ reply }) : notFound();
  } catch (err) {
    return errorResponse(err, "helpdesk.saved-reply.PATCH");
  }
}

/** DELETE /api/helpdesk/saved-replies/[id] */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "helpdesk", edit: true });
    const { id } = await ctx.params;
    if (!isUuid(id) || !(await deleteSavedReply(scope.dataId, id))) return notFound();
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return errorResponse(err, "helpdesk.saved-reply.DELETE");
  }
}

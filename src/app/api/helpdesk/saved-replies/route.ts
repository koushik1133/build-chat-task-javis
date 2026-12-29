import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { SavedReplySchema, errorResponse, parseBody } from "@/lib/helpdesk/http";
import { createSavedReply, listSavedReplies } from "@/lib/helpdesk/saved-replies";

export const runtime = "nodejs";

/** GET /api/helpdesk/saved-replies: the workspace's saved replies, and the business name that fills one of the blanks. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "helpdesk" });
    return NextResponse.json({ replies: await listSavedReplies(scope.dataId), business_name: scope.orgName });
  } catch (err) {
    return errorResponse(err, "helpdesk.saved-replies.GET");
  }
}

/** POST /api/helpdesk/saved-replies: { title, body } */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "helpdesk", edit: true });
    const body = await parseBody(req, SavedReplySchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ reply: await createSavedReply(scope.dataId, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "helpdesk.saved-replies.POST");
  }
}

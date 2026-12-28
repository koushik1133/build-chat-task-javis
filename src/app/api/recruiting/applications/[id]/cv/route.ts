import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId } from "@/lib/recruiting/http";
import { applicationAccess } from "@/lib/recruiting/access";
import { openAttachment } from "@/lib/attachments/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/recruiting/applications/[id]/cv — the application's CV for team viewers and panel interviewers (302 to a signed URL, or bytes locally). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ area: null, edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const { app } = await applicationAccess(s.scope, await paramId(ctx));
    if (!app.cv_attachment_id) return NextResponse.json({ error: "not_found", detail: "No CV on this application" }, { status: 404 });
    const opened = await openAttachment(s.scope.dataId, app.cv_attachment_id);
    if (!opened) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (opened.url) return NextResponse.redirect(opened.url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
    const safe = opened.attachment.file_name.replace(/[^A-Za-z0-9._-]/g, "_");
    return new Response(new Uint8Array(opened.bytes ?? Buffer.alloc(0)), {
      status: 200,
      headers: {
        "Content-Type": opened.attachment.content_type,
        "Content-Disposition": `attachment; filename="${safe}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return hrError(err, "recruiting.cv.GET");
  }
}

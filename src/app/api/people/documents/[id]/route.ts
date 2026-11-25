import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId } from "@/lib/recruiting/http";
import { deleteEmployeeDoc, openEmployeeDoc } from "@/lib/people/documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — download (admins, or the employee for documents shared with them). Audited. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const { opened } = await openEmployeeDoc(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, role: s.scope.role });
    if (opened.url) return NextResponse.redirect(opened.url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
    const safe = opened.attachment.file_name.replace(/[^A-Za-z0-9._-]/g, "_");
    return new Response(new Uint8Array(opened.bytes ?? Buffer.alloc(0)), {
      status: 200,
      headers: { "Content-Type": opened.attachment.content_type, "Content-Disposition": `attachment; filename="${safe}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (err) {
    return hrError(err, "people.document.GET");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const ok = await deleteEmployeeDoc(s.scope.dataId, await paramId(ctx), { userId: s.scope.userId, role: s.scope.role });
    return ok ? NextResponse.json({ deleted: true }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return hrError(err, "people.document.DELETE");
  }
}

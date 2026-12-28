import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { applicationAccess } from "@/lib/recruiting/access";
import { addNote, listTimeline } from "@/lib/recruiting/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NoteSchema = z.object({ text: z.string().trim().min(1).max(4000) }).strict();

/** POST /api/recruiting/applications/[id]/notes — internal note on the timeline (team or panel). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ area: null, edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, NoteSchema);
  if (!body.ok) return body.res;
  try {
    const id = await paramId(ctx);
    const access = await applicationAccess(s.scope, id);
    // Seeing the hiring pipeline is not writing in it: notes come from those who run it or interview for it.
    if (!access.canManage && !access.onPanel) return NextResponse.json({ error: "forbidden", detail: "Your role cannot add notes to this candidate." }, { status: 403 });
    await addNote(s.scope.dataId, id, body.data.text, s.scope.userId);
    return NextResponse.json({ timeline: await listTimeline(s.scope.dataId, id) }, { status: 201 });
  } catch (err) {
    return hrError(err, "recruiting.notes.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { deletePosting, PostingPatchSchema, requirePosting, updatePosting } from "@/lib/recruiting/postings";
import { listApplications, stageCounts } from "@/lib/recruiting/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/recruiting/postings/[id] — posting + its applications (kanban). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const id = await paramId(ctx);
    const posting = await requirePosting(s.scope.dataId, id);
    const [applications, counts] = await Promise.all([listApplications(s.scope.dataId, { posting_id: id, limit: 500 }), stageCounts(s.scope.dataId, id)]);
    return NextResponse.json({ posting: { ...posting, counts }, applications });
  } catch (err) {
    return hrError(err, "recruiting.posting.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, PostingPatchSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ posting: await updatePosting(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId) });
  } catch (err) {
    return hrError(err, "recruiting.posting.PATCH");
  }
}

/** DELETE — drafts without applications are deleted; anything else is closed. */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json(await deletePosting(s.scope.dataId, await paramId(ctx), s.scope.userId));
  } catch (err) {
    return hrError(err, "recruiting.posting.DELETE");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, readJson } from "@/lib/recruiting/http";
import { applyToPosting, listApplications, StaffAddSchema } from "@/lib/recruiting/applications";
import { requirePosting } from "@/lib/recruiting/postings";
import { decodeCursor, page } from "@/lib/public-api/pagination";
import { APPLICATION_STATUSES, type ApplicationStatus } from "@/lib/recruiting/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/recruiting/applications?posting_id=&candidate_id=&stage=&status=&cursor= */
export async function GET(req: NextRequest) {
  const s = await hrScope({ edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    const limit = Math.min(Math.max(Number(sp.get("limit")) || 100, 1), 500);
    const rows = await listApplications(s.scope.dataId, {
      posting_id: sp.get("posting_id")?.slice(0, 100) || null,
      candidate_id: sp.get("candidate_id")?.slice(0, 100) || null,
      stage: sp.get("stage")?.slice(0, 40) || null,
      status: (APPLICATION_STATUSES as readonly string[]).includes(status ?? "") ? (status as ApplicationStatus) : null,
      cursor: decodeCursor(sp.get("cursor")),
      limit: limit + 1,
    });
    const p = page(rows, limit, (r) => ({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ applications: p.data, next_cursor: p.next_cursor });
  } catch (err) {
    return hrError(err, "recruiting.applications.GET");
  }
}

/** POST /api/recruiting/applications — staff adds a candidate to a posting (no consent row; source manual/referral). */
export async function POST(req: NextRequest) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, StaffAddSchema);
  if (!body.ok) return body.res;
  try {
    const { posting_id, source, notify, ...fields } = body.data;
    const posting = await requirePosting(s.scope.dataId, posting_id);
    const application = await applyToPosting(s.scope.dataId, posting, { ...fields, consent: false }, null, { source, actorId: s.scope.userId, notify });
    return NextResponse.json({ application }, { status: 201 });
  } catch (err) {
    return hrError(err, "recruiting.applications.POST");
  }
}

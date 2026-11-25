import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, readJson } from "@/lib/recruiting/http";
import { createPosting, listPostings, PostingInputSchema } from "@/lib/recruiting/postings";
import { POSTING_STATUSES, type PostingStatus } from "@/lib/recruiting/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/recruiting/postings?status= — postings with per-stage application counts. */
export async function GET(req: NextRequest) {
  const s = await hrScope({ edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const raw = req.nextUrl.searchParams.get("status");
    const status = (POSTING_STATUSES as readonly string[]).includes(raw ?? "") ? (raw as PostingStatus) : null;
    return NextResponse.json({ postings: await listPostings(s.scope.dataId, { status, withCounts: true }) });
  } catch (err) {
    return hrError(err, "recruiting.postings.GET");
  }
}

/** POST /api/recruiting/postings — create a posting (draft by default). */
export async function POST(req: NextRequest) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, PostingInputSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ posting: await createPosting(s.scope.dataId, body.data, s.scope.userId) }, { status: 201 });
  } catch (err) {
    return hrError(err, "recruiting.postings.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { addPeerReviewer } from "@/lib/people/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ subject_staff_id: z.string().trim().min(1).max(100), reviewer_user_id: z.string().trim().min(1).max(100) }).strict();

/** POST — assign a peer reviewer for one person in this cycle. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, Body);
  if (!body.ok) return body.res;
  try {
    const created = await addPeerReviewer(s.scope.dataId, await paramId(ctx), body.data.subject_staff_id, body.data.reviewer_user_id);
    return NextResponse.json({ created }, { status: created ? 201 : 200 });
  } catch (err) {
    return hrError(err, "people.cycle.peers");
  }
}

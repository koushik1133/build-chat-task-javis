import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody, paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { z } from "zod";
import { addJobNote } from "@/lib/scheduling/jobs";

const Body = z.object({ note: z.string().trim().min(1).max(2000) }).strict();

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/jobs/[id]/notes — timeline note. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    await addJobNote(scope.dataId, await paramId(ctx), body.data.note, scope.userId);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "jobs.notes.POST");
  }
}

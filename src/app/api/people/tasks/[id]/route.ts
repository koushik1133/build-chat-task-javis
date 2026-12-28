import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { setTaskDone } from "@/lib/people/checklists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ done: z.boolean() }).strict();

/** PATCH /api/people/tasks/[id] — tick a checklist task (the assignee, or any team editor). */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, Body);
  if (!body.ok) return body.res;
  try {
    const checklist = await setTaskDone(s.scope.dataId, await paramId(ctx), body.data.done, { userId: s.scope.userId, canManage: s.scope.can("team", true) });
    return NextResponse.json({ checklist });
  } catch (err) {
    return hrError(err, "people.task.PATCH");
  }
}

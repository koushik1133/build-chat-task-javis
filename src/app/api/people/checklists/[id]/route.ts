import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId } from "@/lib/recruiting/http";
import { cancelChecklist, getChecklist } from "@/lib/people/checklists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const c = await getChecklist(s.scope.dataId, await paramId(ctx));
    return c ? NextResponse.json({ checklist: c }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return hrError(err, "people.checklist.GET");
  }
}

/** DELETE — cancel (history is kept). */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const ok = await cancelChecklist(s.scope.dataId, await paramId(ctx), s.scope.userId);
    return ok ? NextResponse.json({ cancelled: true }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return hrError(err, "people.checklist.DELETE");
  }
}

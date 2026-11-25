import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, readJson } from "@/lib/recruiting/http";
import { ChecklistCreateSchema, createChecklist, listChecklists } from "@/lib/people/checklists";
import { CHECKLIST_KINDS, type ChecklistKind } from "@/lib/people/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/checklists?status=&kind=&staff_id= — team viewers see every checklist (with tasks). */
export async function GET(req: NextRequest) {
  const s = await hrScope({ edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const sp = req.nextUrl.searchParams;
    const kind = sp.get("kind");
    const status = sp.get("status");
    return NextResponse.json({
      checklists: await listChecklists(s.scope.dataId, {
        status: status && ["open", "completed", "cancelled"].includes(status) ? status : null,
        kind: (CHECKLIST_KINDS as readonly string[]).includes(kind ?? "") ? (kind as ChecklistKind) : null,
        staff_id: sp.get("staff_id")?.slice(0, 100) || null,
        withTasks: true,
      }),
    });
  } catch (err) {
    return hrError(err, "people.checklists.GET");
  }
}

/** POST /api/people/checklists — start an onboarding/offboarding checklist for a staff member. */
export async function POST(req: NextRequest) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, ChecklistCreateSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ checklist: await createChecklist(s.scope.dataId, body.data, s.scope.userId) }, { status: 201 });
  } catch (err) {
    return hrError(err, "people.checklists.POST");
  }
}

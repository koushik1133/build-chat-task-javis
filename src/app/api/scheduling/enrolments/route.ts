import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { EnrolInputSchema, enrol, listEnrolments } from "@/lib/scheduling/enrolments";
import { enrolError } from "@/lib/scheduling/enrolments-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scheduling/enrolments?recurrence_id= : who is enrolled in a repeating class. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const rid = req.nextUrl.searchParams.get("recurrence_id");
    if (!rid) return NextResponse.json({ error: "bad_request", detail: "recurrence_id is required" }, { status: 400 });
    return NextResponse.json({ enrolments: await listEnrolments(scope.dataId, rid) });
  } catch (err) {
    return enrolError(err, "scheduling.enrolments.GET");
  }
}

/** POST /api/scheduling/enrolments: enrol a customer once; they are seated in every session still to come. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, EnrolInputSchema);
    if (!body.ok) return body.res;
    const out = await enrol(scope.dataId, body.data, scope.userId);
    void recordAudit(scope, { action: "class.enrolled", entity: "class_enrolment", entityId: out.enrolment.id, after: { seated: out.seated, skipped: out.skipped.length }, req });
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    return enrolError(err, "scheduling.enrolments.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { paramId } from "@/lib/money/http";
import { unenrol } from "@/lib/scheduling/enrolments";
import { enrolError } from "@/lib/scheduling/enrolments-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/scheduling/enrolments/[id]: end the enrolment. Seats in sessions still to come are removed; past ones stay. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const out = await unenrol(scope.dataId, await paramId(ctx), scope.userId);
    void recordAudit(scope, { action: "class.unenrolled", entity: "class_enrolment", entityId: out.enrolment.id, after: { removed: out.removed, kept: out.kept }, req });
    return NextResponse.json(out);
  } catch (err) {
    return enrolError(err, "scheduling.enrolments.DELETE");
  }
}

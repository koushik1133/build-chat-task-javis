import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { paramId, parseBody } from "@/lib/money/http";
import { enrolError } from "@/lib/scheduling/enrolments-http";
import { saveTuition, stopTuition, tuitionView } from "@/lib/scheduling/tuition";
import { TuitionInputSchema } from "@/lib/scheduling/tuition-pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Automatic billing of one enrolment: its settings and the bills raised so far. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json(await tuitionView(scope.dataId, await paramId(ctx)));
  } catch (err) {
    return enrolError(err, "scheduling.enrolments.billing.GET");
  }
}

/** Switch automatic billing on, or change it. Invoices are money, so this needs the billing right. */
export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, TuitionInputSchema);
    if (!body.ok) return body.res;
    const out = await saveTuition(scope.dataId, id, body.data);
    void recordAudit(scope, { action: "class.tuition_saved", entity: "class_enrolment", entityId: id, after: body.data, req });
    return NextResponse.json(out);
  } catch (err) {
    return enrolError(err, "scheduling.enrolments.billing.PUT");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const out = await stopTuition(scope.dataId, id);
    void recordAudit(scope, { action: "class.tuition_stopped", entity: "class_enrolment", entityId: id, req });
    return NextResponse.json(out);
  } catch (err) {
    return enrolError(err, "scheduling.enrolments.billing.DELETE");
  }
}

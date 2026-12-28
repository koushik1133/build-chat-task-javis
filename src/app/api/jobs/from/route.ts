import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { SOURCE_KINDS, createJobFrom } from "@/lib/scheduling/jobs";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({
    kind: z.enum(SOURCE_KINDS),
    id: z.string().min(1).max(100),
    title: z.string().trim().min(1).max(200).optional(),
    /** Name the customer when the source has none (checked to belong to this workspace). */
    contact_id: z.string().max(100).nullable().optional(),
    checklist_template_id: z.string().max(100).nullable().optional(),
  })
  .strict();

/** POST /api/jobs/from — { kind: booking|quote|ticket, id } → job (idempotent per source). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const { kind, id, ...extra } = body.data;
    // A blank customer never wipes the one the booking, quote or ticket already has.
    if (!extra.contact_id) delete extra.contact_id;
    const job = await createJobFrom(scope.dataId, kind, id, extra, scope.userId);
    void recordAudit(scope, { action: "job.created", entity: "service_job", entityId: job.id, after: { from: kind, source_id: id }, req });
    return NextResponse.json({ job }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "jobs.from.POST");
  }
}

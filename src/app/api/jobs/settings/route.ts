import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { getJobBillingSettings, setJobBillingSettings } from "@/lib/money/job-invoice";
import { schedulingError } from "@/lib/scheduling/http";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({
    /** Per hour, minor units of the currency. Null clears the rate (labour is then not billed). */
    labour_rate_minor: z.number().int().min(0).max(1_000_000_000).nullable(),
    labour_currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  })
  .strict();

/** GET /api/jobs/settings — how finished jobs are billed (customer labour rate per hour). */
export async function GET() {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    return NextResponse.json({ settings: await getJobBillingSettings(scope.dataId), canEdit: scope.can("billing", true) });
  } catch (err) {
    return schedulingError(err, "jobs.settings.GET");
  }
}

/** PUT /api/jobs/settings — { labour_rate_minor, labour_currency? }. Billing edit access; separate from staff pay rates. */
export async function PUT(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const settings = await setJobBillingSettings(scope.dataId, body.data);
    void recordAudit(scope, { action: "job.billing_settings.updated", entity: "organization", entityId: scope.dataId, after: { labour_rate_minor: settings.labour_rate_minor, labour_currency: settings.labour_currency }, req });
    return NextResponse.json({ settings });
  } catch (err) {
    return schedulingError(err, "jobs.settings.PUT");
  }
}

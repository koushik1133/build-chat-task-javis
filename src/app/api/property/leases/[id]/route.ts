import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { depositFor, listDepositEntries } from "@/lib/property/deposits";
import { listInspections } from "@/lib/property/inspections";
import { leaseDates, requireLease, runLeaseAction, syncLease } from "@/lib/property/leasing";
import { LeaseAction, rentPeriods, addDays, ymd } from "@/lib/property/pure";
import { listCharges } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One lease: dates, charges, deposit, inspections and the next rent periods. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    let lease = await requireLease(scope.dataId, id);
    if (lease.status === "out_for_signature" && scope.can("billing", true)) lease = await syncLease(scope.dataId, id);
    const today = ymd(new Date());
    const [charges, deposit, inspections] = await Promise.all([listCharges(scope.dataId, { leaseId: id }), depositFor(scope.dataId, "lease", id), listInspections(scope.dataId, { leaseId: id })]);
    const entries = deposit ? await listDepositEntries(scope.dataId, deposit.id) : [];
    return NextResponse.json({ lease, dates: leaseDates(lease, today), charges, deposit, deposit_entries: entries, inspections, schedule: rentPeriods(lease, addDays(today > lease.start_date ? today : lease.start_date, 120)).slice(-6) });
  } catch (err) {
    return propertyErrorResponse(err, "property.leases.[id].GET");
  }
}

/** Send for signature, activate, give notice, renew, end… */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, LeaseAction);
    if (!body.ok) return body.res;
    const lease = await runLeaseAction(scope.dataId, id, body.data, scope.userId);
    await recordAudit(scope, { action: `lease.${body.data.action}`, entity: "prop_lease", entityId: id, after: { status: lease.status }, req });
    return NextResponse.json({ lease });
  } catch (err) {
    return propertyErrorResponse(err, "property.leases.[id].POST");
  }
}

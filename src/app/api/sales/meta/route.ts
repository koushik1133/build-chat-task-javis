import { NextResponse } from "next/server";
import { query } from "@/lib/dsql";
import { getOrgSettings } from "@/lib/org-settings";
import { salesError, salesScope } from "@/lib/sales/http";
import { listPipelines } from "@/lib/sales/pipelines";
import { salesMembers } from "@/lib/sales/refs";
import { tableExists } from "@/lib/table-exists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/sales/meta: pipelines, people and the pickers every tab needs. */
export async function GET() {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const d = s.scope.dataId;
    const [pipelines, members, settings, bookingTypes, sequences] = await Promise.all([
      listPipelines(d),
      salesMembers(d),
      getOrgSettings(d),
      (await tableExists("booking_types")) ? query<{ slug: string; name: string }>(`SELECT slug, name FROM booking_types WHERE user_id = $1 AND active = TRUE ORDER BY name LIMIT 200`, [d]) : [],
      (await tableExists("sequences")) ? query<{ id: string; name: string }>(`SELECT id, name FROM sequences WHERE user_id = $1 AND status = 'active' ORDER BY name LIMIT 200`, [d]) : [],
    ]);
    return NextResponse.json({
      pipelines,
      members,
      currency: settings.currency,
      org_slug: s.scope.orgSlug,
      user_id: s.scope.userId,
      booking_types: bookingTypes,
      sequences,
      can: { edit: s.scope.can("crm", true), quote: s.scope.can("billing", true), commissions: s.scope.can("billing", true) },
    });
  } catch (err) {
    return salesError(err, "sales.meta.GET");
  }
}

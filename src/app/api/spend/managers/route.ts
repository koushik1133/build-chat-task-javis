import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { spendContext, spendError } from "@/lib/spend/http";
import { setStaffManager } from "@/lib/spend/people";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ staff_id: z.string().trim().min(1).max(100), manager_id: z.string().trim().min(1).max(100).nullable() }).strict();

/** PUT /api/spend/managers — set a staff member's line manager (claims route to the manager's login first). */
export async function PUT(req: NextRequest) {
  const s = await spendContext(req, { finance: true, write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body, 4_096);
  if (!body.ok) return body.res;
  try {
    await setStaffManager(s.ctx.scope.dataId, body.data.staff_id, body.data.manager_id);
    void recordAudit(s.ctx.scope, { action: "staff_profile.manager", entity: "staff_profile", entityId: body.data.staff_id, after: { manager_id: body.data.manager_id }, req }).catch(() => undefined);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return spendError(err, "spend.managers.PUT");
  }
}

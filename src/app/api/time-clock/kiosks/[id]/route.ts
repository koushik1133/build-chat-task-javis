import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { revokeKiosk } from "@/lib/timeclock/kiosks";
import { paramId, workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE — turn a kiosk link off. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  try {
    const kiosk = await revokeKiosk(s.scope.dataId, await paramId(ctx));
    void recordAudit(s.scope, { action: "revoke", entity: "time_clock_kiosk", entityId: kiosk.id, req }).catch(() => undefined);
    return NextResponse.json({ kiosk });
  } catch (err) {
    return workforceError(err, "time-clock.kiosks.DELETE");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { listPinStatus, setClockPin } from "@/lib/timeclock/pins";
import { workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const s = await workforceScope(req, false);
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ pins: await listPinStatus(s.scope.dataId) });
  } catch (err) {
    return workforceError(err, "time-clock.pins.GET");
  }
}

const Body = z.object({ staff_id: z.string().min(1).max(100), pin: z.string().regex(/^\d{4,6}$/).nullable() }).strict();

/** PUT { staff_id, pin|null } — set, replace (also unlocks) or clear a clock PIN. The PIN never goes to the audit log. */
export async function PUT(req: NextRequest) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body, 1_024);
  if (!body.ok) return body.res;
  try {
    const r = await setClockPin(s.scope.dataId, body.data.staff_id, body.data.pin, s.scope.userId);
    void recordAudit(s.scope, { action: body.data.pin === null ? "clear_pin" : "set_pin", entity: "time_clock_pin", entityId: body.data.staff_id, req }).catch(() => undefined);
    return NextResponse.json(r);
  } catch (err) {
    return workforceError(err, "time-clock.pins.PUT");
  }
}

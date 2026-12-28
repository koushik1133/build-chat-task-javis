import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ownerAdminOnly } from "@/lib/timeclock/http";
import { ClockSettingsPatchSchema, getClockSettings, updateClockSettings } from "@/lib/timeclock/settings";
import { workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const s = await workforceScope(req, false);
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ settings: await getClockSettings(s.scope.dataId) });
  } catch (err) {
    return workforceError(err, "time-clock.settings.GET");
  }
}

/** PATCH — owner or admin: PIN rule, location check, sites, breaks, longest shift. */
export async function PATCH(req: NextRequest) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  const denied = ownerAdminOnly(s.scope);
  if (denied) return denied;
  const body = await parseBody(req, ClockSettingsPatchSchema, 32_000);
  if (!body.ok) return body.res;
  try {
    const before = await getClockSettings(s.scope.dataId);
    const settings = await updateClockSettings(s.scope.dataId, body.data);
    void recordAudit(s.scope, { action: "update", entity: "time_clock_settings", entityId: s.scope.dataId, before: { location_mode: before.location_mode, crew_pin_required: before.crew_pin_required }, after: body.data, req }).catch(() => undefined);
    return NextResponse.json({ settings });
  } catch (err) {
    return workforceError(err, "time-clock.settings.PATCH");
  }
}

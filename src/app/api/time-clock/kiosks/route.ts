import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { createKiosk, KioskInputSchema, listKiosks } from "@/lib/timeclock/kiosks";
import { workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const s = await workforceScope(req, false);
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ kiosks: await listKiosks(s.scope.dataId) });
  } catch (err) {
    return workforceError(err, "time-clock.kiosks.GET");
  }
}

/** POST { name, site_label? } — the link is in this response only. */
export async function POST(req: NextRequest) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, KioskInputSchema, 2_048);
  if (!body.ok) return body.res;
  try {
    const out = await createKiosk(s.scope.dataId, body.data, s.scope.userId);
    void recordAudit(s.scope, { action: "create", entity: "time_clock_kiosk", entityId: out.kiosk.id, after: { name: out.kiosk.name }, req }).catch(() => undefined);
    return NextResponse.json(out, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return workforceError(err, "time-clock.kiosks.POST");
  }
}

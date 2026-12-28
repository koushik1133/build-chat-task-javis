import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { clockPolicy, clockState, punch } from "@/lib/timeclock/clock";
import { clockError, ownClockScope } from "@/lib/timeclock/http";
import { FixInputSchema, listFixes, requestFix } from "@/lib/timeclock/fixes";
import { getClockSettings, setLocationConsent } from "@/lib/timeclock/settings";
import { listPayslips } from "@/lib/workforce/pay-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/** GET — the caller's own clock, requests and payslips. `staff` is null when no staff profile is linked to their login. */
export async function GET(req: NextRequest) {
  const s = await ownClockScope(req, false);
  if (!s.ok) return s.res;
  if (!s.staffId) return NextResponse.json({ staff: null }, { headers: NO_STORE });
  try {
    const d = s.scope.dataId;
    const [state, policy, fixes, slips] = await Promise.all([clockState(d, s.staffId), clockPolicy(d, s.staffId, "self"), listFixes(d, { staffId: s.staffId, limit: 20 }), listPayslips(d, s.staffId, 24)]);
    return NextResponse.json(
      { staff: state.staff, state, policy, fixes, payslips: slips.map(({ run, line }) => ({ id: line.id, period_from: run.period_from, period_to: run.period_to, pay_date: run.pay_date, gross_minor: line.gross_minor, currency: line.currency })) },
      { headers: NO_STORE }
    );
  } catch (err) {
    return clockError(err, "time-clock.me.GET");
  }
}

const Location = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100_000).nullable().optional() }).strict();
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["clock_in", "clock_out", "break_start", "break_end"]), location: Location.nullable().optional(), location_consent: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("request_fix"), fix: FixInputSchema }).strict(),
  z.object({ action: z.literal("withdraw_location_consent") }).strict(),
]);

export async function POST(req: NextRequest) {
  const s = await ownClockScope(req, true);
  if (!s.ok) return s.res;
  if (!s.staffId) return NextResponse.json({ error: "no_staff_profile", detail: "Your login is not linked to a staff profile yet. Ask a manager to link it." }, { status: 409 });
  const body = await parseBody(req, Body, 8_192);
  if (!body.ok) return body.res;
  const d = s.scope.dataId;
  try {
    if (body.data.action === "request_fix") {
      const fix = await requestFix(d, s.staffId, body.data.fix, { source: "self", actor: s.scope.userId });
      return NextResponse.json({ fix }, { status: 201, headers: NO_STORE });
    }
    if (body.data.action === "withdraw_location_consent") {
      await setLocationConsent(d, s.staffId, (await getClockSettings(d)).location_notice, false);
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }
    const state = await punch(d, s.staffId, body.data.action, "self", { location: body.data.location ?? null, location_consent: body.data.location_consent });
    void recordAudit(s.scope, { action: body.data.action, entity: "attendance", entityId: state.attendance_id ?? s.staffId, req }).catch(() => undefined);
    return NextResponse.json({ state }, { headers: NO_STORE });
  } catch (err) {
    return clockError(err, "time-clock.me.POST");
  }
}

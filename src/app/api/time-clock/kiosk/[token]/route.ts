import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { queryOne } from "@/lib/dsql";
import { parseBody } from "@/lib/money/http";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { clockState, punch } from "@/lib/timeclock/clock";
import { FixInputSchema, requestFix } from "@/lib/timeclock/fixes";
import { clockError } from "@/lib/timeclock/http";
import { kioskPeople, resolveKiosk } from "@/lib/timeclock/kiosks";
import { verifyClockPin } from "@/lib/timeclock/pins";

/** Public: the shared clock-in screen. The link identifies the kiosk; the PIN identifies the person, on every request. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };
type Ctx = { params: Promise<{ token: string }> };

const limited = () => NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } });
const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });

/** GET — kiosk name and the people who have a clock PIN (first name and initial only). */
export async function GET(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`kiosk:get:${clientIp(req)}`, 60, 60_000)).allowed) return limited();
  try {
    const kiosk = await resolveKiosk((await ctx.params).token);
    if (!kiosk) return notFound();
    const [org, people] = await Promise.all([queryOne<{ name: string }>(`SELECT name FROM organizations WHERE owner_user_id = $1`, [kiosk.user_id]), kioskPeople(kiosk.user_id)]);
    return NextResponse.json({ workspace: org?.name ?? "", kiosk: { name: kiosk.name, site_label: kiosk.site_label }, people }, { headers: NO_STORE });
  } catch (err) {
    return clockError(err, "kiosk.GET");
  }
}

const Base = { staff_id: z.string().min(1).max(100), pin: z.string().regex(/^\d{4,6}$/) };
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["status", "clock_in", "clock_out", "break_start", "break_end"]), ...Base }).strict(),
  z.object({ action: z.literal("request_fix"), ...Base, fix: FixInputSchema }).strict(),
]);

/** POST { action, staff_id, pin, … } */
export async function POST(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`kiosk:post:${clientIp(req)}`, 60, 60_000)).allowed) return limited();
  const kiosk = await resolveKiosk((await ctx.params).token).catch(() => null);
  if (!kiosk) return notFound();
  if (!(await rateLimitAsync(`kiosk:${kiosk.id}`, 120, 60_000)).allowed) return limited();
  const body = await parseBody(req, Body, 4_096);
  if (!body.ok) return body.res;
  const { staff_id: staffId, pin } = body.data;
  const d = kiosk.user_id;
  try {
    if (body.data.action === "status") {
      await verifyClockPin(d, staffId, pin);
      return NextResponse.json({ state: await clockState(d, staffId) }, { headers: NO_STORE });
    }
    if (body.data.action === "request_fix") {
      await verifyClockPin(d, staffId, pin);
      await requestFix(d, staffId, body.data.fix, { source: "kiosk", actor: `kiosk:${kiosk.id}` });
      return NextResponse.json({ state: await clockState(d, staffId) }, { status: 201, headers: NO_STORE });
    }
    const state = await punch(d, staffId, body.data.action, "kiosk", { pin, kiosk: { id: kiosk.id, site_label: kiosk.site_label } });
    return NextResponse.json({ state }, { headers: NO_STORE });
  } catch (err) {
    return clockError(err, "kiosk.POST");
  }
}

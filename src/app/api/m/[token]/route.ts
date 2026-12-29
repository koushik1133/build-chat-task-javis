import { clientIp as trustedClientIp } from "@/lib/request-limits";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { rateLimitAsync } from "@/lib/request-limits";
import { parseBody } from "@/lib/money/http";
import { FixInputSchema } from "@/lib/timeclock/fixes";
import { CrewActionError, getCrewDay, resolveCrewToken, runCrewAction } from "@/lib/crew";
import { CalendarDate } from "@/lib/validation/calendar-date";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

function ip(req: NextRequest): string {
  return trustedClientIp(req);
}

const NO_STORE = { "Cache-Control": "no-store" };

/** GET /api/m/[token]?tz= — today's tasks and bookings for the crew link. */
export async function GET(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`crew:${ip(req)}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const { token } = await ctx.params;
    const t = await resolveCrewToken(token);
    if (!t) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const day = await getCrewDay(t, req.nextUrl.searchParams.get("tz"));
    return NextResponse.json(day, { headers: NO_STORE });
  } catch (err) {
    console.error("[crew] GET failed:", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

const Pin = z.string().regex(/^\d{4,6}$/).nullable().optional();
const Punch = {
  pin: Pin,
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100_000).nullable().optional() }).strict().nullable().optional(),
  location_consent: z.boolean().optional(),
};

const ActionBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("complete_task"), taskId: z.string().min(1).max(64), done: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("add_note"), note: z.string().min(1).max(2000), bookingId: z.string().max(64).nullable().optional() }).strict(),
  z.object({ action: z.literal("clock_in"), ...Punch }).strict(),
  z.object({ action: z.literal("clock_out"), ...Punch }).strict(),
  z.object({ action: z.literal("break_start"), pin: Pin }).strict(),
  z.object({ action: z.literal("break_end"), pin: Pin }).strict(),
  z.object({ action: z.literal("request_fix"), pin: Pin, fix: FixInputSchema }).strict(),
  z.object({ action: z.literal("withdraw_location_consent") }).strict(),
  z
    .object({
      action: z.literal("request_leave"),
      kind: z.enum(["vacation", "sick", "unpaid", "other"]),
      starts_on: CalendarDate,
      ends_on: CalendarDate,
      note: z.string().max(2000).nullable().optional(),
    })
    .strict(),
  z.object({ action: z.literal("job_status"), jobId: z.string().min(1).max(64), status: z.enum(["en_route", "on_site", "completed"]), note: z.string().max(2000).nullable().optional() }).strict(),
  z.object({ action: z.literal("job_checklist"), jobId: z.string().min(1).max(64), itemId: z.string().min(1).max(100), done: z.boolean().optional(), notes: z.string().max(2000).nullable().optional() }).strict(),
  z.object({ action: z.literal("job_parts"), jobId: z.string().min(1).max(64), parts: z.array(z.object({ product_id: z.string().min(1).max(100), qty: z.number().int().min(0).max(10_000) }).strict()).max(100) }).strict(),
  z.object({ action: z.literal("job_signature"), jobId: z.string().min(1).max(64), name: z.string().trim().min(1).max(200), svg_path: z.string().max(20_000).nullable().optional(), typed_confirm: z.boolean().optional() }).strict(),
]);

/** POST /api/m/[token] — {action: complete_task|add_note|clock_in|clock_out|break_start|break_end|request_fix|withdraw_location_consent|request_leave|job_status|job_checklist|job_parts|job_signature} */
export async function POST(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`crew:${ip(req)}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const { token } = await ctx.params;
  const t = await resolveCrewToken(token).catch(() => null);
  if (!t) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  const parsed = await parseBody(req, ActionBody, 32_768);
  if (!parsed.ok) return parsed.res;
  try {
    const action = parsed.data.action === "job_signature" ? { ...parsed.data, ip: ip(req) } : parsed.data;
    const result = await runCrewAction(t, action);
    return NextResponse.json({ ok: true, ...result }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof CrewActionError) return NextResponse.json({ error: err.message, ...(err.code ? { code: err.code } : {}) }, { status: err.status });
    console.error("[crew] POST failed:", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

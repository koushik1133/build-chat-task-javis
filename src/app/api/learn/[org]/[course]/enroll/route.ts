import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { parseBody } from "@/lib/money/http";
import { learningErrorResponse, NO_STORE } from "@/lib/learning/http";
import { resolveLearnOrg, SelfEnrollSchema, selfEnroll } from "@/lib/learning/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; course: string }> };

/**
 * POST /api/learn/[org]/[course]/enroll — free self-enrolment { name, email, consent? }.
 * The access link is emailed, never returned. 5 / hour / IP and 3 / hour / email.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const ip = clientIp(req);
    if (!(await rateLimitAsync(`learn:enroll:${ip}`, 5, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const { org: orgSlug, course } = await ctx.params;
    const org = await resolveLearnOrg(orgSlug);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, SelfEnrollSchema, 4_096);
    if (!body.ok) return body.res;
    if (!(await rateLimitAsync(`learn:enroll:email:${org.dataId}:${body.data.email}`, 3, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    await selfEnroll(org.dataId, course, body.data);
    // Same body whether or not the address was already enrolled (no enumeration).
    return NextResponse.json({ ok: true, message: "Check your email for your access link." }, { status: 202, headers: NO_STORE });
  } catch (err) {
    return learningErrorResponse(err, "learn.enroll.POST");
  }
}

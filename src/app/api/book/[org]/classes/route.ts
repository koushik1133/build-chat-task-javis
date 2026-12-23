import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { parseBody } from "@/lib/money/http";
import { recordConsent } from "@/lib/privacy/consent";
import { publicServiceTax } from "@/lib/money/public-tax";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { queryOne } from "@/lib/dsql";
import { loadTypeConfig } from "@/lib/scheduling/availability";
import { loadAccessRule, publicAccessFor } from "@/lib/memberships/class-access";
import { needsProvenEmail } from "@/lib/scheduling/class-access-pure";
import { classPayPlan } from "@/lib/scheduling/class-payments";
import { ClassError, bookSeat, getSession, joinWaitlist, listSessions, resendSeatEmail } from "@/lib/scheduling/classes";
import { requestSeat } from "@/lib/scheduling/confirmations";
import { NO_STORE, schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
// Seat counts are live: never cache.
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string }> };

async function limited(req: NextRequest, bucket: string, n: number): Promise<NextResponse | null> {
  const { allowed } = await rateLimitAsync(`${bucket}:${clientIp(req)}`, n, 60_000);
  return allowed ? null : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
}

/** GET /api/book/[org]/classes?from=&to= — public class timetable with seats left. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const block = await limited(req, "book-classes", 60);
  if (block) return block;
  try {
    const org = await resolveOrgBySlug((await ctx.params).org);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const sp = req.nextUrl.searchParams;
    const now = new Date();
    const from = sp.get("from") ? new Date(sp.get("from") as string) : now;
    const to = sp.get("to") ? new Date(sp.get("to") as string) : new Date(from.getTime() + 14 * 86_400_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() - from.getTime() > 62 * 86_400_000) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
    const rows = await listSessions(org.dataId, { from: from < now ? now : from, to, status: "scheduled", limit: 300 });
    // What a membership means for each class, so the page can say whether it is members only, free or cheaper for members.
    const access = await publicAccessFor(org.dataId, [...new Set(rows.map((s) => s.booking_type_id))]).catch(() => new Map());
    const tax = rows.some((s) => s.price_minor) ? await publicServiceTax(org.dataId) : null;
    // What booking each class type online costs now; null where it is not paid online.
    const online = new Map<string, { amountMinor: number; totalMinor: number; currency: string; refundable: boolean; cutoffHours: number; holdMinutes: number; account: boolean } | null>();
    const packs = rows.length ? Boolean(await queryOne(`SELECT id FROM session_packs WHERE user_id = $1 AND remaining > 0 LIMIT 1`, [org.dataId]).catch(() => null)) : false;
    for (const typeId of new Set(rows.map((s) => s.booking_type_id))) {
      const a = access.get(typeId) ?? null;
      const plan = a?.mode === "members_only" ? null : await classPayPlan(org.dataId, typeId).catch(() => null);
      online.set(typeId, plan ? { amountMinor: plan.dueMinor, totalMinor: plan.totalMinor, currency: plan.currency, refundable: plan.refundable, cutoffHours: plan.cutoffHours, holdMinutes: plan.holdMinutes, account: packs || a !== null } : null);
    }
    const sessions = rows.map((s) => ({
      id: s.id,
      name: s.type_name,
      startsAt: new Date(s.starts_at).toISOString(),
      endsAt: new Date(s.ends_at).toISOString(),
      instructor: s.staff_name,
      room: s.resource_name,
      capacity: s.capacity,
      seatsLeft: Math.max(0, s.capacity - s.booked_count),
      waitlist: s.waitlist_count,
      priceMinor: s.price_minor,
      tax,
      currency: s.currency,
      access: access.get(s.booking_type_id) ?? null,
      online: online.get(s.booking_type_id) ?? null,
    }));
    return NextResponse.json({ org: { name: org.name, slug: org.slug }, sessions }, { headers: NO_STORE });
  } catch (err) {
    return schedulingError(err, "book.classes.GET");
  }
}

const Body = z
  .object({
    session_id: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320),
    phone: z.string().trim().max(40).nullable().optional(),
    /** Join the waitlist when the class is full (otherwise 409). */
    waitlist: z.boolean().optional(),
    /** On a class paid online: use a membership or prepaid session instead (by emailed link). */
    use_account: z.boolean().optional(),
    consent: z.object({ marketing: z.boolean() }).strict().optional(),
  })
  .strict();

/** An instant booking answers no sooner than this, so a repeat one is not told apart from a new one by how fast it came back. */
const MIN_ANSWER_MS = 500;

/**
 * POST /api/book/[org]/classes — book a seat (201), join the waitlist (202) or, for a pay-first class, email a confirmation link (202).
 * A class paid online holds the seat and answers 201 with `payment.url` to pay it.
 * The answer never depends on what the address already holds: no "already booked", no waitlist place and no
 * cancel link (the email carries it), because the caller has not shown that the address is theirs.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const started = Date.now();
  const answer = async (body: Record<string, unknown>, status: number) => {
    await new Promise((done) => setTimeout(done, Math.max(0, MIN_ANSWER_MS - (Date.now() - started))));
    return NextResponse.json(body, { status, headers: NO_STORE });
  };
  const booked = () => answer({ seat: { status: "booked" } }, 201);
  const waitlisted = () => answer({ waitlist: { status: "waiting" } }, 202);
  const block = await limited(req, "book-classes-post", 20);
  if (block) return block;
  try {
    const org = await resolveOrgBySlug((await ctx.params).org);
    if (!org) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, Body, 8_192);
    if (!body.ok) return body.res;
    const d = body.data;
    // Per address too: each request sends an email there.
    if (!(await rateLimitAsync(`book-classes-email:${org.dataId}:${d.email.toLowerCase()}`, 10, 3_600_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "3600" } });
    const evidence = { ip: clientIp(req), ua: req.headers.get("user-agent"), text_version: "booking:classes" };
    try {
      const session = await getSession(org.dataId, d.session_id);
      if (!session) return NextResponse.json({ error: "not_found", detail: "Session not found" }, { status: 404 });
      const [cfg, rule] = await Promise.all([loadTypeConfig(org.dataId, session.booking_type_id), loadAccessRule(org.dataId, session.booking_type_id)]);
      // Paid online: no proof is needed to pay. A members-only class still asks for it.
      const payOnline = rule.mode !== "members_only" && !d.use_account && Boolean(await classPayPlan(org.dataId, session.booking_type_id));
      if (d.use_account || (needsProvenEmail(rule.mode, cfg.requiresPayment) && !payOnline)) {
        // Same answer for every address: whether it holds a credit or a membership only shows in the email it receives.
        await requestSeat(org.dataId, d.session_id, { name: d.name, email: d.email, phone: d.phone ?? null, marketing: d.consent?.marketing ?? null });
        return NextResponse.json({ confirm: { sent: true } }, { status: 202, headers: NO_STORE });
      }
      const made = await bookSeat(org.dataId, d.session_id, { name: d.name, email: d.email, phone: d.phone ?? null, source: "public" });
      // Consent only lands on a contact this booking created (an unverified form never flips an existing customer's choice).
      if (d.consent && made.contactCreated && made.seat.contact_id) {
        const status = d.consent.marketing ? "granted" : "withdrawn";
        for (const purpose of ["marketing_email", "marketing_sms"] as const) void recordConsent(org.dataId, { kind: "contact", id: made.seat.contact_id }, purpose, status, "form", evidence).catch(() => undefined);
      }
      if (made.payment) return await answer({ seat: { status: "awaiting_payment" }, payment: { url: made.payment.url, amount_minor: made.payment.amountMinor, currency: made.payment.currency, expires_at: made.payment.expiresAt } }, 201);
      return await booked();
    } catch (err) {
      if (err instanceof ClassError && err.code === "already_booked") {
        const { roomForOthers } = await resendSeatEmail(org.dataId, d.session_id, d.email);
        if (roomForOthers) return await booked();
        if (d.waitlist) return await waitlisted();
        throw new ClassError("full", "This session is full.", 409);
      }
      if (err instanceof ClassError && err.code === "full" && d.waitlist) {
        await joinWaitlist(org.dataId, { sessionId: d.session_id, name: d.name, email: d.email, phone: d.phone ?? null });
        return await waitlisted();
      }
      throw err;
    }
  } catch (err) {
    return schedulingError(err, "book.classes.POST");
  }
}

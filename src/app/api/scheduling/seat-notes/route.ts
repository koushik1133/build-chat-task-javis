import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { isUndefinedColumn, query } from "@/lib/dsql";
import { schedulingError } from "@/lib/scheduling/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scheduling/seat-notes?session_id=: what covered each seat of a session (membership, enrolment, member rate). */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const sessionId = req.nextUrl.searchParams.get("session_id");
    if (!sessionId || sessionId.length > 100) return NextResponse.json({ error: "bad_request", detail: "session_id is required" }, { status: 400 });
    try {
      const rows = await query<{ id: string; plan_name: string | null; subscription_id: string | null; member_discount_bp: number | null; enrolment_id: string | null }>(
        `SELECT b.id, p.name AS plan_name, b.subscription_id, b.member_discount_bp, b.enrolment_id
           FROM class_bookings b
           LEFT JOIN customer_subscriptions s ON s.id = b.subscription_id AND s.user_id = b.user_id
           LEFT JOIN membership_plans p ON p.id = s.plan_id AND p.user_id = b.user_id
          WHERE b.user_id = $1 AND b.session_id = $2 AND (b.subscription_id IS NOT NULL OR b.member_discount_bp IS NOT NULL OR b.enrolment_id IS NOT NULL)`,
        [scope.dataId, sessionId]
      );
      const notes: Record<string, { membership: string | null; discount_percent: number | null; enrolled: boolean }> = {};
      for (const r of rows) notes[r.id] = { membership: r.subscription_id ? r.plan_name ?? "Membership" : null, discount_percent: r.member_discount_bp ? Number(r.member_discount_bp) / 100 : null, enrolled: Boolean(r.enrolment_id) };
      return NextResponse.json({ notes });
    } catch (err) {
      if (isUndefinedColumn(err)) return NextResponse.json({ notes: {} });
      throw err;
    }
  } catch (err) {
    return schedulingError(err, "scheduling.seat-notes.GET");
  }
}

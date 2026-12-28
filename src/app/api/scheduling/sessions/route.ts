import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { RecurringSessionsSchema, SessionInputSchema, createRecurringSessions, createSession, listSessions } from "@/lib/scheduling/classes";
import { SESSION_STATUSES, type SessionStatus } from "@/lib/scheduling/pure";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scheduling/sessions?from=&to=&type=&status= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const sp = req.nextUrl.searchParams;
    const from = sp.get("from") ? new Date(sp.get("from") as string) : new Date(Date.now() - 86_400_000);
    const to = sp.get("to") ? new Date(sp.get("to") as string) : new Date(from.getTime() + 30 * 86_400_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
    const status = sp.get("status");
    const sessions = await listSessions(scope.dataId, {
      from,
      to,
      bookingTypeId: sp.get("type"),
      status: status && (SESSION_STATUSES as readonly string[]).includes(status) ? (status as SessionStatus) : null,
      limit: Math.min(Math.max(Number(sp.get("limit")) || 200, 1), 500),
    });
    return NextResponse.json({ sessions });
  } catch (err) {
    return schedulingError(err, "scheduling.sessions.GET");
  }
}

/** POST /api/scheduling/sessions — one session, or a timetable when `freq` is given (skips + reports conflicts). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const raw = req.clone();
    const peek = (await raw.json().catch(() => ({}))) as Record<string, unknown>;
    if (peek && typeof peek === "object" && "freq" in peek) {
      const body = await parseBody(req, RecurringSessionsSchema);
      if (!body.ok) return body.res;
      const r = await createRecurringSessions(scope.dataId, body.data);
      void recordAudit(scope, { action: "class.timetable_created", entity: "recurrence", entityId: r.recurrenceId, after: { created: r.created.length, skipped: r.skipped.length }, req });
      return NextResponse.json({ recurrence_id: r.recurrenceId, sessions: r.created, skipped: r.skipped }, { status: 201 });
    }
    const body = await parseBody(req, SessionInputSchema);
    if (!body.ok) return body.res;
    const session = await createSession(scope.dataId, body.data);
    void recordAudit(scope, { action: "class.session_created", entity: "class_session", entityId: session.id, req });
    return NextResponse.json({ session }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "scheduling.sessions.POST");
  }
}

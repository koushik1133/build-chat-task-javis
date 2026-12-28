import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { EVENT_STATUSES, EventInputSchema, type EventStatus } from "@/lib/ticketing/pure";
import { createEvent, listEvents, orgSlugFor } from "@/lib/ticketing/store";
import { eventListStats } from "@/lib/ticketing/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ticketing/events?status=&q=&upcoming=1 — the org's events with sold / checked-in counts. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const rawStatus = sp.get("status");
    const status = rawStatus && (EVENT_STATUSES as readonly string[]).includes(rawStatus) ? (rawStatus as EventStatus) : null;
    const [events, org_slug] = await Promise.all([listEvents(scope.dataId, { status, q: sp.get("q"), upcoming: sp.get("upcoming") === "1", limit: 200 }), orgSlugFor(scope.dataId)]);
    const stats = await eventListStats(scope.dataId, events.map((e) => e.id));
    return NextResponse.json({ events: events.map((e) => ({ ...e, sold: stats.get(e.id)?.sold ?? 0, checked_in: stats.get(e.id)?.checked_in ?? 0 })), org_slug });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.events.GET");
  }
}

/** POST /api/ticketing/events — create a draft event. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, EventInputSchema, 128_000);
    if (!body.ok) return body.res;
    const event = await createEvent(scope.dataId, body.data, scope.userId);
    await recordAudit(scope, { action: "event.create", entity: "ticketed_event", entityId: event.id, after: { title: event.title, slug: event.slug, starts_at: event.starts_at }, req });
    return NextResponse.json({ event }, { status: 201 });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.events.POST");
  }
}

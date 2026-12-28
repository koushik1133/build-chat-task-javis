import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { decodeCursor, encodeCursor } from "@/lib/public-api/pagination";
import { ticketingErrorResponse } from "@/lib/ticketing/http";
import { attendeesCsv, TICKET_STATUSES, type TicketStatus } from "@/lib/ticketing/pure";
import { getEvent } from "@/lib/ticketing/store";
import { listAttendees } from "@/lib/ticketing/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ticketing/events/:id/attendees?q=&status=&cursor= — paged; `format=csv` exports everything (audited). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const { id } = await ctx.params;
    const event = await getEvent(scope.dataId, id);
    if (!event) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const sp = req.nextUrl.searchParams;
    const raw = sp.get("status");
    const status = raw && (TICKET_STATUSES as readonly string[]).includes(raw) ? (raw as TicketStatus) : null;
    if (sp.get("format") === "csv") {
      const rows = await listAttendees(scope.dataId, id, { status, q: sp.get("q"), limit: 5000 });
      await recordAudit(scope, { action: "event.attendees.export", entity: "ticketed_event", entityId: id, after: { rows: rows.length }, req });
      return new NextResponse(attendeesCsv(rows, event.questions), {
        status: 200,
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="attendees-${event.slug}.csv"`, "Cache-Control": "no-store" },
      });
    }
    const limit = Math.min(Math.max(Number(sp.get("limit")) || 50, 1), 200);
    const rows = await listAttendees(scope.dataId, id, { status, q: sp.get("q"), limit: limit + 1, cursor: decodeCursor(sp.get("cursor")), ticketTypeId: sp.get("ticket_type_id") });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return NextResponse.json({ attendees: page, next_cursor: rows.length > limit && last ? encodeCursor({ created_at: last.created_at, id: last.id }) : null });
  } catch (err) {
    return ticketingErrorResponse(err, "ticketing.attendees.GET");
  }
}

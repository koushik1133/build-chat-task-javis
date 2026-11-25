import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { getEvent } from "@/lib/ticketing/store";
import { listAttendees } from "@/lib/ticketing/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listEventAttendees, async ({ principal, params, query, list }) => {
  mustFind(await getEvent(principal.dataId, params.id), "Event");
  const rows = await listAttendees(principal.dataId, params.id, { status: query.status ?? null, ticketTypeId: query.ticket_type_id ?? null, q: query.q ?? list.q, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

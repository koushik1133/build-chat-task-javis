import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listReservations } from "@/lib/restaurant/reservations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listRestaurantReservations, async ({ principal, query, list }) => {
  const rows = await listReservations(principal.dataId, { status: query.status ?? null, from: query.from ? new Date(query.from) : undefined, to: query.to ? new Date(query.to) : undefined, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

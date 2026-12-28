import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listSales } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listPosSales, async ({ principal, query, list }) => {
  const rows = await listSales(principal.dataId, { status: query.status ?? null, registerId: query.register_id ?? null, sessionId: query.session_id ?? null, q: list.q, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

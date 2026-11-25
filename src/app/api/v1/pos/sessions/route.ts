import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listSessions } from "@/lib/pos/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listPosSessions, async ({ principal, query, list }) => {
  const rows = await listSessions(principal.dataId, { registerId: query.register_id ?? null, status: query.status ?? null, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.opened_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

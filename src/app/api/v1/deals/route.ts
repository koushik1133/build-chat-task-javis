import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listDeals } from "@/lib/sales/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listDeals, async ({ principal, query, list }) => {
  const rows = await listDeals(principal.dataId, {
    status: query.status ?? null,
    pipeline_id: query.pipeline_id ?? null,
    stage_id: query.stage_id ?? null,
    owner_user_id: query.owner_user_id ?? null,
    contact_id: query.contact_id ?? null,
    q: query.q ?? list.q,
    cursor: list.cursor,
    limit: list.limit + 1,
  });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listJobs } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listServiceJobs, async ({ principal, query, list }) => {
  const rows = await listJobs(principal.dataId, { status: query.status ?? null, staffId: query.staff_id ?? null, q: query.q ?? null, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

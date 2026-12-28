import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listDonors } from "@/lib/fundraising/donors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listDonors, async ({ principal, query, list }) => {
  const rows = await listDonors(principal.dataId, { segment: query.segment ?? null, q: query.q ?? list.q, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.updated_at, id: r.contact_id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

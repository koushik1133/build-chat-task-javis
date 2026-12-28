import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listSubmissions } from "@/lib/forms/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listFormSubmissions, async ({ principal, query, list }) => {
  const rows = await listSubmissions(principal.dataId, { form_id: query.form_id ?? null, contact_id: query.contact_id ?? null, status: query.status ?? null, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

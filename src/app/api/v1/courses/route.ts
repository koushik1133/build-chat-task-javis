import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listCourses } from "@/lib/learning/courses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listCourses, async ({ principal, query, list }) => {
  const all = await listCourses(principal.dataId, { status: query.status ?? null, limit: 500 });
  // Stable keyset order for paging: newest first.
  const sorted = [...all].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1));
  const cur = list.cursor;
  const after = cur ? sorted.filter((c) => c.created_at < cur.created_at || (c.created_at === cur.created_at && c.id < cur.id)) : sorted;
  const p = page(after.slice(0, list.limit + 1), list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

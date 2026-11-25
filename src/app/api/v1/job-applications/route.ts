import { listApplications } from "@/lib/recruiting/applications";
import { toPublicApplication } from "@/lib/recruiting/views";
import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Keyset-paginated (created_at desc, id desc); CV text, answers and scorecards are never exposed here. */
export const GET = op(ROUTES.listJobApplications, async ({ principal, query, list }) => {
  const rows = await listApplications(principal.dataId, { posting_id: query.posting_id ?? null, stage: query.stage ?? null, status: query.status ?? null, cursor: list.cursor ?? null, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data.map(toPublicApplication), meta: { next_cursor: p.next_cursor } };
});

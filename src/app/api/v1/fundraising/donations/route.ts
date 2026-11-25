import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listDonations } from "@/lib/fundraising/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listDonations, async ({ principal, query, list }) => {
  const rows = await listDonations(principal.dataId, {
    status: query.status ?? null,
    campaignId: query.campaign_id ?? null,
    fundId: query.fund_id ?? null,
    contactId: query.contact_id ?? null,
    method: query.method ?? null,
    q: query.q ?? list.q,
    cursor: list.cursor,
    limit: list.limit + 1,
  });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

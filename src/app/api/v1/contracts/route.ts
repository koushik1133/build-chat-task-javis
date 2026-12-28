import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listContracts } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listContracts, async ({ principal, query, list }) => {
  const rows = await listContracts(principal.dataId, {
    status: query.status ?? null,
    type: query.type ?? null,
    counterparty_kind: query.counterparty_kind ?? null,
    ending_within_days: query.ending_within_days ?? null,
    q: list.q,
    cursor: list.cursor,
    limit: list.limit + 1,
  });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});

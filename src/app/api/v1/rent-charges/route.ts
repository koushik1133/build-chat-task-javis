import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { listCharges } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listRentCharges, async ({ principal, query, list }) => ({
  data: await listCharges(principal.dataId, { leaseId: query.lease_id ?? null, from: query.from ?? null, to: query.to ?? null, limit: list.limit }),
  meta: { next_cursor: null },
}));

import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { hasScope } from "@/lib/public-api/scopes";
import { getProductionOrder } from "@/lib/manufacturing/production";
import { viewLog } from "@/lib/manufacturing/visibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Individual rates are staff data: a key without `read:team` gets the operation logs without them. */
export const GET = op(ROUTES.getProductionOrder, async ({ principal, params }) => {
  const o = mustFind(await getProductionOrder(principal.dataId, params.id), "Production order");
  if (hasScope(principal.scopes, "read:team")) return { data: o };
  return { data: { ...o, operation_logs: (o.operation_logs ?? []).map((l) => viewLog(l, { seesRates: false, staffId: null })) } };
});

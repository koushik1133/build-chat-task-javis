import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getProductionOrder } from "@/lib/manufacturing/production";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getProductionOrder, async ({ principal, params }) => ({ data: mustFind(await getProductionOrder(principal.dataId, params.id), "Production order") }));

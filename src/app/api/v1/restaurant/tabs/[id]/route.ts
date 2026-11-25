import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getTab } from "@/lib/restaurant/tabs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getRestaurantTab, async ({ principal, params }) => ({ data: mustFind(await getTab(principal.dataId, params.id), "Tab") }));

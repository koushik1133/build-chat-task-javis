import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getHireItem } from "@/lib/property/hire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getHireItem, async ({ principal, params }) => ({ data: mustFind(await getHireItem(principal.dataId, params.id), "Hire item") }));

import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getUnit } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getUnit, async ({ principal, params }) => ({ data: mustFind(await getUnit(principal.dataId, params.id), "Unit") }));

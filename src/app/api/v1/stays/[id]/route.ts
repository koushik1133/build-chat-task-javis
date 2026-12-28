import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getStay } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getStay, async ({ principal, params }) => ({ data: mustFind(await getStay(principal.dataId, params.id), "Stay") }));

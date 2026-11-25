import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getAsset } from "@/lib/assets/assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getAsset, async ({ principal, params }) => ({ data: mustFind(await getAsset(principal.dataId, params.id), "Asset") }));

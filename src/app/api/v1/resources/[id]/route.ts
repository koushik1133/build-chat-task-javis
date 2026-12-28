import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getResource } from "@/lib/scheduling/resources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getResource, async ({ principal, params }) => ({ data: mustFind(await getResource(principal.dataId, params.id), "Resource") }));

import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getProperty } from "@/lib/property/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getProperty, async ({ principal, params }) => ({ data: mustFind(await getProperty(principal.dataId, params.id), "Property") }));

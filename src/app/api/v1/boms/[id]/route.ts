import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getBom } from "@/lib/manufacturing/boms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getBom, async ({ principal, params }) => ({ data: mustFind(await getBom(principal.dataId, params.id), "Bill of materials") }));

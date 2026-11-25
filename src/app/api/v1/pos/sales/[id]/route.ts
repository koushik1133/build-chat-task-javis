import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getSale } from "@/lib/pos/sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getPosSale, async ({ principal, params }) => ({ data: mustFind(await getSale(principal.dataId, params.id), "POS sale") }));

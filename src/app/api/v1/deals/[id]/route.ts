import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getDeal } from "@/lib/sales/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getDeal, async ({ principal, params }) => ({ data: mustFind(await getDeal(principal.dataId, params.id), "Deal") }));

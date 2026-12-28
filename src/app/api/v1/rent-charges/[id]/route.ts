import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getCharge } from "@/lib/property/rent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getRentCharge, async ({ principal, params }) => ({ data: mustFind(await getCharge(principal.dataId, params.id), "Rent charge") }));

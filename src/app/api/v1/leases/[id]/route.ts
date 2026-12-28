import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getLease } from "@/lib/property/leasing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getLease, async ({ principal, params }) => ({ data: mustFind(await getLease(principal.dataId, params.id), "Lease") }));

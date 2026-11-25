import { getPayRun } from "@/lib/workforce/pay-runs";
import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getPayRun, async ({ principal, params }) => ({ data: mustFind(await getPayRun(principal.dataId, params.id), "Pay run") }));

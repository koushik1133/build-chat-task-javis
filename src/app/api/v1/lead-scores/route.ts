import { ROUTES } from "@/lib/public-api/registry";
import { op, singlePage } from "@/lib/public-api/handler";
import { listScores } from "@/lib/sales/scoring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listLeadScores, async ({ principal, query, list }) => singlePage(await listScores(principal.dataId, { band: query.band ?? null, limit: list.limit })));

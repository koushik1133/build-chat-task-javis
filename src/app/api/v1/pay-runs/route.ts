import { listPayRuns } from "@/lib/workforce/pay-runs";
import { ROUTES } from "@/lib/public-api/registry";
import { op, singlePage } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listPayRuns, async ({ principal, query, list }) => singlePage(await listPayRuns(principal.dataId, { status: query.status ?? null, limit: list.limit })));

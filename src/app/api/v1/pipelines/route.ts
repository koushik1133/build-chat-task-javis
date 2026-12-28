import { ROUTES } from "@/lib/public-api/registry";
import { op, singlePage } from "@/lib/public-api/handler";
import { listPipelines } from "@/lib/sales/pipelines";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listPipelines, async ({ principal, list }) => singlePage((await listPipelines(principal.dataId)).slice(0, list.limit)));

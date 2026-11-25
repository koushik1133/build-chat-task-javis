import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getJob } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getServiceJob, async ({ principal, params }) => ({ data: mustFind(await getJob(principal.dataId, params.id), "Service job") }));

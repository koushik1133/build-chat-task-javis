import { getApplication } from "@/lib/recruiting/applications";
import { toPublicApplication } from "@/lib/recruiting/views";
import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getJobApplication, async ({ principal, params }) => ({ data: toPublicApplication(mustFind(await getApplication(principal.dataId, params.id), "Job application")) }));

import { getPosting } from "@/lib/recruiting/postings";
import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getJobPosting, async ({ principal, params }) => ({ data: mustFind(await getPosting(principal.dataId, params.id), "Job posting") }));

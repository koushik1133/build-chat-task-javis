import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getReview } from "@/lib/reputation/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getReview, async ({ principal, params }) => ({ data: mustFind(await getReview(principal.dataId, params.id), "Review") }));

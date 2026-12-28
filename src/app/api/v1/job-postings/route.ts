import { listPostings } from "@/lib/recruiting/postings";
import { ROUTES } from "@/lib/public-api/registry";
import { op, singlePage } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listJobPostings, async ({ principal, query, list }) => singlePage((await listPostings(principal.dataId, { status: query.status ?? null })).slice(0, list.limit)));

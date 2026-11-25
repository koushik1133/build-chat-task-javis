import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { listPublicPostings } from "@/lib/recruiting/postings";
import { publicJobUrls } from "@/lib/recruiting/views";
import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind, singlePage } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public, unauthenticated jobs feed for a workspace (job boards, embeds). */
export const GET = op(ROUTES.listPublicJobs, async ({ params }) => {
  const org = mustFind(await resolveOrgBySlug(params.org), "Workspace");
  const jobs = await listPublicPostings(org.dataId);
  return singlePage(jobs.map((j) => ({ ...j, ...publicJobUrls(org.slug, j.slug) })));
});

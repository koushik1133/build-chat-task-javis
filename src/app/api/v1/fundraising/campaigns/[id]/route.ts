import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getCampaign } from "@/lib/fundraising/campaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getFundCampaign, async ({ principal, params }) => ({ data: mustFind(await getCampaign(principal.dataId, params.id), "Campaign") }));

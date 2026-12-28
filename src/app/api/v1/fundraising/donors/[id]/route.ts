import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getDonor } from "@/lib/fundraising/donors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getDonor, async ({ principal, params }) => ({ data: mustFind(await getDonor(principal.dataId, params.id), "Donor") }));

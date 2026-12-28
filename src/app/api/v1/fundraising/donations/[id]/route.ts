import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getDonation } from "@/lib/fundraising/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getDonation, async ({ principal, params }) => ({ data: mustFind(await getDonation(principal.dataId, params.id), "Donation") }));

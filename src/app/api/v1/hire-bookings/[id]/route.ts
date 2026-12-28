import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getHireBooking } from "@/lib/property/hire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getHireBooking, async ({ principal, params }) => ({ data: mustFind(await getHireBooking(principal.dataId, params.id), "Hire booking") }));

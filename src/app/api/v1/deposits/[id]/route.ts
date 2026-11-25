import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getDeposit } from "@/lib/payment-plans/deposits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getDeposit, async ({ principal, params }) => ({ data: mustFind(await getDeposit(principal.dataId, params.id), "Deposit") }));

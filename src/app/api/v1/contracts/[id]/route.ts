import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getContract } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getContract, async ({ principal, params }) => ({ data: mustFind(await getContract(principal.dataId, params.id), "Contract") }));

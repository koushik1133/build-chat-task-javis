import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getContract } from "@/lib/contracts/store";
import { listObligations } from "@/lib/contracts/obligations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listContractObligations, async ({ principal, params }) => {
  mustFind(await getContract(principal.dataId, params.id), "Contract");
  return { data: await listObligations(principal.dataId, params.id), meta: { next_cursor: null } };
});

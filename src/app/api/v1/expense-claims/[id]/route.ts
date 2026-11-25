import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getClaimDetail } from "@/lib/spend/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** API keys act for the whole org (read:billing): no per-claimant filtering. */
export const GET = op(ROUTES.getExpenseClaim, async ({ principal, params }) => {
  const claim = mustFind(await getClaimDetail(principal.dataId, params.id, null), "Expense claim");
  const { can_decide: _d, can_edit: _e, ...data } = claim;
  void _d;
  void _e;
  return { data };
});

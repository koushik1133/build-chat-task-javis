import { accountsWithBalances } from "@/lib/ledger/accounts";
import { ROUTES } from "@/lib/public-api/registry";
import { op, singlePage } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listLedgerAccounts, async ({ principal, query, list }) => {
  const rows = await accountsWithBalances(principal.dataId, { asOf: query.as_of ?? null, includeArchived: query.archived === "true" });
  return singlePage(rows.slice(0, Math.min(Math.max(list.limit, 200), 1000)));
});

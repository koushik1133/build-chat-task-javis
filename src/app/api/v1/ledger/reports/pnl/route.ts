import { getProfitAndLoss } from "@/lib/ledger/reports";
import { toYmd } from "@/lib/ledger/types";
import { ROUTES } from "@/lib/public-api/registry";
import { libCall, op } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getProfitAndLoss, async ({ principal, query }) => {
  const today = toYmd(new Date());
  return { data: await libCall(() => getProfitAndLoss(principal.dataId, query.from ?? `${today.slice(0, 7)}-01`, query.to ?? today)) };
});

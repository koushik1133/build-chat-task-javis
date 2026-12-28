import { getTrialBalance } from "@/lib/ledger/reports";
import { toYmd } from "@/lib/ledger/types";
import { ROUTES } from "@/lib/public-api/registry";
import { libCall, op } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getTrialBalance, async ({ principal, query }) => ({ data: await libCall(() => getTrialBalance(principal.dataId, query.as_of ?? toYmd(new Date()))) }));

import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { periodKeysBetween } from "@/lib/ledger/pure";
import { BudgetInputSchema, listBudgets, upsertBudget } from "@/lib/ledger/reports";
import { parseBody } from "@/lib/money/http";
import { isYmd } from "@/lib/ledger/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?from=&to= — budgets for the months in the range. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const from = req.nextUrl.searchParams.get("from") ?? "";
    const to = req.nextUrl.searchParams.get("to") ?? "";
    if (!isYmd(from) || !isYmd(to)) return NextResponse.json({ error: "invalid_query", detail: "from and to are required (YYYY-MM-DD)" }, { status: 400 });
    return NextResponse.json({ budgets: await listBudgets(scope.dataId, periodKeysBetween(from, to)) });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.budgets.GET");
  }
}

/** POST { account_id, period_key, amount_minor } — 0 clears. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, BudgetInputSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ budget: await upsertBudget(scope.dataId, body.data) });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.budgets.POST");
  }
}

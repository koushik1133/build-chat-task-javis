import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { autoMatch, reconcileStatement, reconcileSummary } from "@/lib/ledger/reconcile";
import { paramId, parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — reconcile summary: statement vs ledger balance, counts, unreconciled lines. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing" });
    return NextResponse.json({ summary: await reconcileSummary(scope.dataId, await paramId(ctx)) });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.statement.GET");
  }
}

const Body = z.object({ action: z.enum(["auto_match", "reconcile"]) }).strict();

/** POST { action: "auto_match" | "reconcile" } — reconcile locks every line of the statement. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    if (body.data.action === "auto_match") {
      const result = await autoMatch(scope.dataId, id, scope.userId);
      return NextResponse.json({ result, summary: await reconcileSummary(scope.dataId, id) });
    }
    const summary = await reconcileStatement(scope.dataId, id, scope.userId);
    void recordAudit(scope, { action: "ledger.bank_reconciled", entity: "bank_statement", entityId: id, after: { ledger_balance_minor: summary.ledger_balance_minor }, req });
    return NextResponse.json({ summary });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.statement.POST");
  }
}

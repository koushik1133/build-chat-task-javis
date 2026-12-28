import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { importCardCsv, listCardTxns } from "@/lib/spend/cards";
import { spendContext, spendError } from "@/lib/spend/http";
import { Currency } from "@/lib/spend/types";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/spend/cards?status=unmatched|matched|ignored — corporate card transactions (finance). */
export async function GET(req: NextRequest) {
  const s = await spendContext(req, { finance: true });
  if (!s.ok) return s.res;
  try {
    const st = req.nextUrl.searchParams.get("status");
    const status = st === "unmatched" || st === "matched" || st === "ignored" ? st : null;
    return NextResponse.json({ transactions: await listCardTxns(s.ctx.scope.dataId, { status }) });
  } catch (err) {
    return spendError(err, "spend.cards.GET");
  }
}

const Body = z.object({ csv: z.string().min(1).max(2_000_000), currency: Currency.optional(), day_first: z.boolean().default(false) }).strict();

/** POST /api/spend/cards — import a statement CSV and auto-match. Re-imports are deduplicated. */
export async function POST(req: NextRequest) {
  const s = await spendContext(req, { finance: true, write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body, 2_100_000);
  if (!body.ok) return body.res;
  try {
    const result = await importCardCsv(s.ctx.scope.dataId, body.data.csv, { currency: body.data.currency ?? (await getWorkspaceCurrency(s.ctx.scope.dataId)), dayFirst: body.data.day_first });
    void recordAudit(s.ctx.scope, { action: "expense_card.import", entity: "expense_card_import", entityId: result.batch, after: { inserted: result.inserted, matched: result.matched, duplicates: result.duplicates }, req }).catch(() => undefined);
    return NextResponse.json({ result }, { status: 201 });
  } catch (err) {
    return spendError(err, "spend.cards.POST");
  }
}

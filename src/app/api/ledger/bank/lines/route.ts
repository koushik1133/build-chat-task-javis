import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { listLines, setExcluded, suggestMatches } from "@/lib/ledger/reconcile";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?statement_id=&account_id=&status=&suggest=1 — with suggest=1 each unmatched line carries its top 3 matches. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const sp = req.nextUrl.searchParams;
    const lines = await listLines(scope.dataId, { statement_id: sp.get("statement_id"), account_id: sp.get("account_id"), status: sp.get("status"), limit: 500 });
    if (sp.get("suggest") !== "1") return NextResponse.json({ lines });
    const out = [];
    for (const l of lines) out.push(l.match_status === "unmatched" && out.length < 100 ? { ...l, suggestions: await suggestMatches(scope.dataId, l.id, 3) } : { ...l, suggestions: [] });
    return NextResponse.json({ lines: out });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.lines.GET");
  }
}

const Patch = z.object({ line_id: z.string().min(1).max(100), excluded: z.boolean() }).strict();

/** PATCH { line_id, excluded } — exclude a line from reconciliation (e.g. a duplicate) or bring it back. */
export async function PATCH(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Patch);
    if (!body.ok) return body.res;
    return NextResponse.json({ line: await setExcluded(scope.dataId, body.data.line_id, body.data.excluded) });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.bank.lines.PATCH");
  }
}

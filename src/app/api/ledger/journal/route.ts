import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { JournalInputSchema, createManualEntry, listEntries } from "@/lib/ledger/journal";
import { parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/ledger/journal?status=&source_kind=&account_id=&from=&to=&q=&before=&limit= (newest number first; `before` is the keyset cursor). */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const sp = req.nextUrl.searchParams;
    const limit = Math.min(Math.max(Number(sp.get("limit") ?? 50) || 50, 1), 200);
    const before = Number(sp.get("before"));
    const rows = await listEntries(scope.dataId, {
      status: sp.get("status"), source_kind: sp.get("source_kind"), account_id: sp.get("account_id"), from: sp.get("from"), to: sp.get("to"), q: sp.get("q"),
      before: Number.isInteger(before) && before > 0 ? before : null, limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    return NextResponse.json({ entries: page, next_cursor: rows.length > limit ? String(page[page.length - 1].number) : null });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.journal.GET");
  }
}

/** POST manual journal { entry_date, memo?, currency?, lines[], post? } — saved as a draft unless post: true. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, JournalInputSchema, 256_000);
    if (!body.ok) return body.res;
    const entry = await createManualEntry(scope.dataId, body.data, scope.userId);
    void recordAudit(scope, { action: entry.status === "posted" ? "ledger.journal_posted" : "ledger.journal_drafted", entity: "journal_entry", entityId: entry.id, after: { number: entry.number, entry_date: entry.entry_date, total_minor: entry.total_minor ?? 0 }, req });
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.journal.POST");
  }
}

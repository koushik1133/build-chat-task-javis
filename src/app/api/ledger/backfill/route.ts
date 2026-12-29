import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { backfillLedger } from "@/lib/ledger/posting";
import { parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";
import { CalendarDate } from "@/lib/validation/calendar-date";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({
    from: CalendarDate,
    cursor: z.string().max(200).nullable().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();

/** POST { from, cursor?, limit? } — one bounded backfill step; call again with the returned cursor until done. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "books", edit: true });
    const rl = await rateLimitAsync(`ledger:backfill:${scope.dataId}`, 120, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const result = await backfillLedger(scope.dataId, { from: body.data.from, cursor: body.data.cursor ?? null, limit: body.data.limit ?? 100 });
    return NextResponse.json({ result });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.backfill.POST");
  }
}

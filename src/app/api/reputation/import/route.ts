import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { reputationError } from "@/lib/reputation/errors";
import { importCsv } from "@/lib/reputation/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ csv: z.string().min(1).max(1_000_000), source_id: z.string().min(1).max(100).optional(), dry_run: z.boolean().default(false) }).strict();

/** POST: import reviews from CSV text (rating, author, text, date columns). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, Body, 1_200_000);
    if (!body.ok) return body.res;
    const result = await importCsv(scope.dataId, body.data.csv, { sourceId: body.data.source_id, dryRun: body.data.dry_run });
    if (!body.data.dry_run) await recordAudit(scope, { action: "review.import", entity: "review", entityId: "csv", after: { created: result.created, duplicates: result.duplicates }, req });
    return NextResponse.json({ result });
  } catch (err) {
    return reputationError(err, "reputation.import.POST");
  }
}

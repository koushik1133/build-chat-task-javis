import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { buildJobReport } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/jobs/[id]/report — job report PDF (checklist, parts, photos list, signature). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    const { bytes, filename } = await buildJobReport(scope.dataId, await paramId(ctx));
    return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${filename}"`, "Cache-Control": "no-store" } });
  } catch (err) {
    return schedulingError(err, "jobs.report.GET");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { salesError, salesScope } from "@/lib/sales/http";
import { createPipeline, listPipelines } from "@/lib/sales/pipelines";
import { PipelineInputSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ pipelines: await listPipelines(s.scope.dataId) });
  } catch (err) {
    return salesError(err, "sales.pipelines.GET");
  }
}

export async function POST(req: NextRequest) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, PipelineInputSchema);
  if (!body.ok) return body.res;
  try {
    const pipeline = await createPipeline(s.scope.dataId, body.data);
    void recordAudit(s.scope, { action: "pipeline.create", entity: "sales_pipeline", entityId: pipeline.id, after: { name: pipeline.name }, req });
    return NextResponse.json({ pipeline }, { status: 201 });
  } catch (err) {
    return salesError(err, "sales.pipelines.POST");
  }
}

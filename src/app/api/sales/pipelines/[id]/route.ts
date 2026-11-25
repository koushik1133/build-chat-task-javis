import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { idParam, salesError, salesScope } from "@/lib/sales/http";
import { archivePipeline, updatePipeline } from "@/lib/sales/pipelines";
import { PipelinePatchSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, PipelinePatchSchema);
  if (!body.ok) return body.res;
  try {
    const pipeline = await updatePipeline(s.scope.dataId, await idParam(ctx), body.data);
    void recordAudit(s.scope, { action: "pipeline.update", entity: "sales_pipeline", entityId: pipeline.id, after: { name: pipeline.name, stages: pipeline.stages.length }, req });
    return NextResponse.json({ pipeline });
  } catch (err) {
    return salesError(err, "sales.pipeline.PATCH");
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    await archivePipeline(s.scope.dataId, id);
    void recordAudit(s.scope, { action: "pipeline.archive", entity: "sales_pipeline", entityId: id, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return salesError(err, "sales.pipeline.DELETE");
  }
}

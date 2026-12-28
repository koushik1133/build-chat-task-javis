import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { mfgErrorResponse, mfgGuard } from "@/lib/manufacturing/http";
import {
  cancelProductionOrder,
  CompleteSchema,
  completeProductionOrder,
  IssueSchema,
  issueMaterials,
  OperationLogSchema,
  OperationStopSchema,
  orderAvailability,
  productionVariance,
  recordOperation,
  ReleaseSchema,
  releaseProductionOrder,
  startOperation,
  stopOperation,
} from "@/lib/manufacturing/production";
import { costViewer, viewLog, viewOrder, viewVariance } from "@/lib/manufacturing/visibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; action: string }> };

/** GET /api/manufacturing/orders/[id]/(availability|variance) */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { id, action } = await ctx.params;
  if (action !== "availability" && action !== "variance") return NextResponse.json({ error: "not_found" }, { status: 404 });
  const g = await mfgGuard(req, { edit: false, bucket: `mo.${action}` });
  if (!g.ok) return g.res;
  try {
    if (action === "availability") return NextResponse.json({ availability: await orderAvailability(g.scope.dataId, id) });
    return NextResponse.json({ variance: viewVariance(await productionVariance(g.scope.dataId, id), await costViewer(g.scope)) });
  } catch (err) {
    return mfgErrorResponse(err, `manufacturing.orders.${action}.GET`);
  }
}

const StartSchema = z.object({ seq: z.number().int().min(1).max(10_000), staff_id: z.string().max(100).nullable().optional() }).strict();
const FLOOR_ACTIONS = new Set(["start", "stop", "operation"]);
const ACTIONS = new Set(["release", "issue", "complete", "cancel", ...FLOOR_ACTIONS]);

/**
 * POST /api/manufacturing/orders/[id]/(release|issue|operation|start|stop|complete|cancel)
 * Shop-floor actions (operation/start/stop) need edit on `production`; the rest edit on `billing`.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const { id, action } = await ctx.params;
  if (!ACTIONS.has(action)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const g = await mfgGuard(req, { edit: true, bucket: `mo.${action}`, area: FLOOR_ACTIONS.has(action) ? "production" : "billing" });
  if (!g.ok) return g.res;
  const { dataId, userId } = g.scope;
  const audit = (extra: Record<string, unknown> = {}) => void recordAudit({ dataId, userId }, { action: `production_order.${action}`, entity: "production_order", entityId: id, after: extra, req });
  try {
    const viewer = await costViewer(g.scope);
    switch (action) {
      case "release": {
        const body = await parseBody(req, ReleaseSchema);
        if (!body.ok) return body.res;
        const out = await releaseProductionOrder(dataId, id, { allowShortage: body.data.allow_shortage, actorId: userId });
        audit({ shortage: !out.availability.ok });
        return NextResponse.json({ production_order: viewOrder(out.order, viewer), availability: out.availability, reserved: out.reserved });
      }
      case "issue": {
        const body = await parseBody(req, IssueSchema, 128_000);
        if (!body.ok) return body.res;
        const out = await issueMaterials(dataId, id, body.data.lines ?? null, userId);
        audit({ issued: out.issued });
        return NextResponse.json({ production_order: viewOrder(out.order, viewer), issued: out.issued });
      }
      case "operation": {
        const body = await parseBody(req, OperationLogSchema);
        if (!body.ok) return body.res;
        return NextResponse.json({ production_order: viewOrder(await recordOperation(dataId, id, body.data, userId), viewer) }, { status: 201 });
      }
      case "start": {
        const body = await parseBody(req, StartSchema);
        if (!body.ok) return body.res;
        return NextResponse.json({ log: viewLog(await startOperation(dataId, id, body.data, userId), viewer) }, { status: 201 });
      }
      case "stop": {
        const body = await parseBody(req, OperationStopSchema);
        if (!body.ok) return body.res;
        return NextResponse.json({ log: viewLog(await stopOperation(dataId, id, body.data, userId), viewer) });
      }
      case "complete": {
        const body = await parseBody(req, CompleteSchema);
        if (!body.ok) return body.res;
        const out = await completeProductionOrder(dataId, id, body.data, userId);
        audit({ received: out.received, scrapped: out.scrapped, unit_cost_minor: out.unit_cost_minor, final: out.final });
        return NextResponse.json({ production_order: viewOrder(out.order, viewer), received: out.received, scrapped: out.scrapped, unit_cost_minor: viewer.seesRates ? out.unit_cost_minor : null, absorbed_minor: viewer.seesRates ? out.absorbed_minor : null, product_cost_minor: viewer.seesRates ? out.product_cost_minor : null, lot_ids: out.lot_ids, final: out.final });
      }
      default: {
        const order = await cancelProductionOrder(dataId, id);
        audit();
        return NextResponse.json({ production_order: viewOrder(order, viewer) });
      }
    }
  } catch (err) {
    return mfgErrorResponse(err, `manufacturing.orders.${action}.POST`);
  }
}

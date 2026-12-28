import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { ownerAdminOnly } from "@/lib/timeclock/http";
import { approvePayRun, deletePayRun, getPayRun, refreshPayRun } from "@/lib/workforce/pay-runs";
import { paramId, workforceError, workforceScope } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const s = await workforceScope(req, false);
  if (!s.ok) return s.res;
  const denied = ownerAdminOnly(s.scope);
  if (denied) return denied;
  try {
    const out = await getPayRun(s.scope.dataId, await paramId(ctx));
    return out ? NextResponse.json(out) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return workforceError(err, "pay-runs.id.GET");
  }
}

const Body = z.object({ action: z.enum(["approve", "refresh"]) }).strict();

/** POST { action: approve | refresh } */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  const denied = ownerAdminOnly(s.scope);
  if (denied) return denied;
  const body = await parseBody(req, Body, 1_024);
  if (!body.ok) return body.res;
  try {
    const id = await paramId(ctx);
    const out = body.data.action === "approve" ? await approvePayRun(s.scope.dataId, id, s.scope.userId) : await refreshPayRun(s.scope.dataId, id);
    void recordAudit(s.scope, { action: body.data.action, entity: "pay_run", entityId: id, after: { totals: out.run.totals }, req }).catch(() => undefined);
    return NextResponse.json(out);
  } catch (err) {
    return workforceError(err, "pay-runs.id.POST");
  }
}

/** DELETE — drafts only. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const s = await workforceScope(req, true);
  if (!s.ok) return s.res;
  const denied = ownerAdminOnly(s.scope);
  if (denied) return denied;
  try {
    const id = await paramId(ctx);
    await deletePayRun(s.scope.dataId, id);
    void recordAudit(s.scope, { action: "delete", entity: "pay_run", entityId: id, req }).catch(() => undefined);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return workforceError(err, "pay-runs.id.DELETE");
  }
}

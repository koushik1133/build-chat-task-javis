import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { dailyStats, deleteForm, requireForm, updateForm } from "@/lib/forms/store";
import { FormPatchSchema } from "@/lib/forms/types";
import { parseBody } from "@/lib/money/http";
import { idParam, salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    const form = await requireForm(s.scope.dataId, id);
    return NextResponse.json({ form, daily: await dailyStats(s.scope.dataId, id) });
  } catch (err) {
    return salesError(err, "form.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, FormPatchSchema, 128_000);
  if (!body.ok) return body.res;
  try {
    const form = await updateForm(s.scope.dataId, await idParam(ctx), body.data);
    void recordAudit(s.scope, { action: "form.update", entity: "form", entityId: form.id, after: { name: form.name, status: form.status }, req });
    return NextResponse.json({ form });
  } catch (err) {
    return salesError(err, "form.PATCH");
  }
}

/** DELETE removes a form nobody answered; otherwise it is archived. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    const outcome = await deleteForm(s.scope.dataId, id);
    void recordAudit(s.scope, { action: `form.${outcome}`, entity: "form", entityId: id, req });
    return NextResponse.json({ outcome });
  } catch (err) {
    return salesError(err, "form.DELETE");
  }
}

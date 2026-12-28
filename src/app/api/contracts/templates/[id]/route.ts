import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { assembleTemplate, deleteContractTemplate, getContractTemplate, updateContractTemplate } from "@/lib/contracts/clauses";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ContractTemplatePatchSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — the template plus an assembled preview (unrendered merge fields). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const { id } = await ctx.params;
    const template = await getContractTemplate(scope.dataId, id);
    if (!template) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ template, preview: await assembleTemplate(scope.dataId, template, template.name) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.template.GET");
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ContractTemplatePatchSchema, 128_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ template: await updateContractTemplate(scope.dataId, id, body.data, scope.userId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.template.PATCH");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    if (!(await deleteContractTemplate(scope.dataId, id, scope.userId))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return contractErrorResponse(err, "contracts.template.DELETE");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { contractErrorResponse } from "@/lib/contracts/http";
import { contractDetail } from "@/lib/contracts/lifecycle";
import { ContractPatchSchema } from "@/lib/contracts/schemas";
import { deleteContract, updateContract } from "@/lib/contracts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — contract + versions, approvals, obligations, related invoices/quote, document, activity. Syncs the signing outcome first. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const { id } = await ctx.params;
    return NextResponse.json(await contractDetail(scope.dataId, id));
  } catch (err) {
    return contractErrorResponse(err, "contracts.id.GET");
  }
}

/** PATCH — metadata; terms only while editable (approved/in-review contracts drop back to draft). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ContractPatchSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ contract: await updateContract(scope.dataId, id, body.data, scope.userId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.id.PATCH");
  }
}

/** DELETE — drafts only. */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    const ok = await deleteContract(scope.dataId, id, scope.userId);
    if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return contractErrorResponse(err, "contracts.id.DELETE");
  }
}

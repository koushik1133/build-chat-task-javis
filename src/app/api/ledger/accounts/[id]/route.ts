import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { recordAudit } from "@/lib/audit";
import { AccountPatchSchema, getAccount, updateAccount } from "@/lib/ledger/accounts";
import { ledgerErrorResponse } from "@/lib/ledger/http";
import { paramId, parseBody } from "@/lib/money/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing" });
    const account = await getAccount(scope.dataId, await paramId(ctx));
    if (!account) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ account });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.account.GET");
  }
}

/** PATCH { name?, code?, archived? } */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const id = await paramId(ctx);
    const body = await parseBody(req, AccountPatchSchema);
    if (!body.ok) return body.res;
    const account = await updateAccount(scope.dataId, id, body.data);
    void recordAudit(scope, { action: "ledger.account_updated", entity: "ledger_account", entityId: id, after: { ...body.data }, req });
    return NextResponse.json({ account });
  } catch (err) {
    return ledgerErrorResponse(err, "ledger.account.PATCH");
  }
}

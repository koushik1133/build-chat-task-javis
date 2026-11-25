import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { reopenContract } from "@/lib/contracts/approvals";
import { contractErrorResponse } from "@/lib/contracts/http";
import {
  attachDocument,
  createBillingSchedule,
  generateDocument,
  letExpire,
  linkBilling,
  renewContract,
  sendContract,
  submitContract,
  syncSignature,
  terminateContract,
} from "@/lib/contracts/lifecycle";
import { ContractActionSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/contracts/[id]/actions — one lifecycle step:
 * generate_document | attach_document | submit | reopen | send | sync | renew | let_expire | terminate | link_billing | create_schedule.
 * Billing actions need billing edit rights on top of crm.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const { id } = await ctx.params;
    const body = await parseBody(req, ContractActionSchema);
    if (!body.ok) return body.res;
    const a = body.data;
    if ((a.action === "link_billing" || a.action === "create_schedule") && !scope.can("billing", true)) {
      return NextResponse.json({ error: "forbidden", detail: "Linking billing needs edit access to Billing" }, { status: 403 });
    }
    const actor = scope.userId;
    switch (a.action) {
      case "generate_document":
        return NextResponse.json(await generateDocument(scope.dataId, id, a.template_id, { merge_data: a.merge_data, signers: a.signers }, actor));
      case "attach_document":
        return NextResponse.json({ contract: await attachDocument(scope.dataId, id, a.document_id, actor) });
      case "submit":
        return NextResponse.json(await submitContract(scope.dataId, id, actor));
      case "reopen":
        return NextResponse.json({ contract: await reopenContract(scope.dataId, id, actor) });
      case "send":
        return NextResponse.json(await sendContract(scope.dataId, id, { message: a.message, expires_in_days: a.expires_in_days, signers: a.signers }, actor));
      case "sync":
        return NextResponse.json({ contract: await syncSignature(scope.dataId, id) });
      case "renew":
        return NextResponse.json({ contract: await renewContract(scope.dataId, id, { term_months: a.term_months, value_minor: a.value_minor, note: a.note }, actor) });
      case "let_expire":
        return NextResponse.json({ contract: await letExpire(scope.dataId, id, actor) });
      case "terminate":
        return NextResponse.json({ contract: await terminateContract(scope.dataId, id, { reason: a.reason, effective_date: a.effective_date }, actor) });
      case "link_billing":
        return NextResponse.json({ contract: await linkBilling(scope.dataId, id, a.billing_kind, a.billing_ref_id, actor) });
      case "create_schedule":
        return NextResponse.json({ contract: await createBillingSchedule(scope.dataId, id, { amount_minor: a.amount_minor, interval: a.interval, auto_send: a.auto_send }, actor) }, { status: 201 });
    }
  } catch (err) {
    return contractErrorResponse(err, "contracts.actions.POST");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { PaymentAccountError, accountUse, chooseAccount, disconnectAccount, getAccount, recheckAccount, renameAccount, replaceKeys, setWebhookSecret } from "@/lib/payments/accounts";
import { paymentErrorResponse, requirePaymentAdmin } from "@/lib/payments/admin";
import { limit, readBody } from "@/lib/security/http";
import { requireStepUp } from "@/lib/security/step-up";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "cache-control": "no-store" } as const;
type Ctx = { params: Promise<{ id: string }> };

/** GET: one account and what depends on it (shown before disconnecting). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requirePaymentAdmin(false);
    const { id } = await ctx.params;
    const account = await getAccount(scope.dataId, id);
    if (!account) throw new PaymentAccountError("not_found", "Payment account not found.", 404);
    return NextResponse.json({ account, use: await accountUse(scope.dataId, id) }, { headers: NO_STORE });
  } catch (err) {
    return paymentErrorResponse(err, "payments.account.GET");
  }
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rename"), display_name: z.string().trim().min(1).max(120) }).strict(),
  z.object({ action: z.literal("webhook_secret"), webhook_secret: z.string().trim().min(8).max(300) }).strict(),
  z.object({ action: z.literal("keys"), keys: z.discriminatedUnion("provider", [
    z.object({ provider: z.literal("stripe"), secret_key: z.string().trim().min(10).max(300) }).strict(),
    z.object({ provider: z.literal("razorpay"), key_id: z.string().trim().min(8).max(100), key_secret: z.string().trim().min(8).max(200) }).strict(),
  ]) }).strict(),
  z.object({ action: z.literal("activate") }).strict(),
  z.object({ action: z.literal("deactivate") }).strict(),
  z.object({ action: z.literal("check") }).strict(),
]);

/** POST { action }: everything that changes where money goes, or the keys, needs a fresh proof of identity. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requirePaymentAdmin(true);
    const { id } = await ctx.params;
    await limit(`payment-account:${scope.dataId}`, 60, 600_000);
    const b = await readBody(req, Body);
    const before = await getAccount(scope.dataId, id);
    if (!before) throw new PaymentAccountError("not_found", "Payment account not found.", 404);
    if (b.action !== "check" && b.action !== "rename") await requireStepUp(scope, "bank_details");
    if (b.action === "rename") await renameAccount(scope.dataId, id, b.display_name);
    else if (b.action === "webhook_secret") await setWebhookSecret(scope.dataId, id, b.webhook_secret);
    else if (b.action === "keys") await replaceKeys(scope.dataId, id, b.keys);
    else if (b.action === "check") await recheckAccount(scope.dataId, id);
    else if (b.action === "activate") await chooseAccount(scope.dataId, id, scope.userId);
    else if (before.active) await chooseAccount(scope.dataId, null, scope.userId);
    const account = await getAccount(scope.dataId, id);
    const view = (a: typeof before | null) => (a ? { display_name: a.display_name, status: a.status, active: a.active, account_ref: a.account_ref } : null);
    if (b.action !== "check") await recordAudit(scope, { action: `payment_account.${b.action}`, entity: "payment_account", entityId: id, before: view(before), after: view(account), req });
    return NextResponse.json({ account }, { headers: NO_STORE });
  } catch (err) {
    return paymentErrorResponse(err, "payments.account.POST");
  }
}

const Confirm = z.object({ confirm: z.literal(true) }).strict();

/** DELETE { confirm: true }: erase the keys. The answer to GET lists what stops being charged automatically. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requirePaymentAdmin(true);
    const { id } = await ctx.params;
    await readBody(req, Confirm);
    await requireStepUp(scope, "bank_details");
    const before = await getAccount(scope.dataId, id);
    if (!before) throw new PaymentAccountError("not_found", "Payment account not found.", 404);
    const use = await accountUse(scope.dataId, id);
    await disconnectAccount(scope.dataId, id, scope.userId);
    await recordAudit(scope, { action: "payment_account.disconnected", entity: "payment_account", entityId: id, before: { provider: before.provider, account_ref: before.account_ref, active: before.active }, after: { memberships: use.memberships, plans: use.plans, gifts: use.gifts, cards: use.cards }, req });
    void emitEvent(scope.dataId, { type: "payment_account.disconnected", entity: "payment_account", entityId: id, data: { provider: before.provider, mode: before.mode } });
    return NextResponse.json({ ok: true, use }, { headers: NO_STORE });
  } catch (err) {
    return paymentErrorResponse(err, "payments.account.DELETE");
  }
}

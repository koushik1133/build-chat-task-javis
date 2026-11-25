import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { connectAccount, listAccounts } from "@/lib/payments/accounts";
import { paymentErrorResponse, requirePaymentAdmin } from "@/lib/payments/admin";
import { capabilities } from "@/lib/payments/resolve";
import { isEncryptionConfigured } from "@/lib/secure-store";
import { limit, readBody } from "@/lib/security/http";
import { requireStepUp } from "@/lib/security/step-up";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "cache-control": "no-store" } as const;

/** GET: the workspace's payment accounts. Never a key. */
export async function GET() {
  try {
    const scope = await requirePaymentAdmin(false);
    return NextResponse.json({ accounts: await listAccounts(scope.dataId), capabilities: await capabilities(scope.dataId), can_store_keys: isEncryptionConfigured() }, { headers: NO_STORE });
  } catch (err) {
    return paymentErrorResponse(err, "payments.accounts.GET");
  }
}

const name = z.string().trim().max(120).optional();
const Body = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("stripe"), secret_key: z.string().trim().min(10).max(300), display_name: name }).strict(),
  z.object({ provider: z.literal("razorpay"), key_id: z.string().trim().min(8).max(100), key_secret: z.string().trim().min(8).max(200), display_name: name }).strict(),
]);

/** POST: connect an account with its own keys. They are checked with a read call before anything is saved. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requirePaymentAdmin(true);
    await limit(`payment-connect:${scope.dataId}`, 10, 600_000);
    const b = await readBody(req, Body);
    await requireStepUp(scope, "bank_details");
    const account = await connectAccount(
      scope.dataId,
      b.provider === "stripe" ? { provider: "stripe", secret_key: b.secret_key } : { provider: "razorpay", key_id: b.key_id, key_secret: b.key_secret },
      { displayName: b.display_name ?? null, actor: scope.userId }
    );
    await recordAudit(scope, { action: "payment_account.connected", entity: "payment_account", entityId: account.id, after: { provider: account.provider, mode: account.mode, account_ref: account.account_ref, display_name: account.display_name }, req });
    void emitEvent(scope.dataId, { type: "payment_account.connected", entity: "payment_account", entityId: account.id, data: { provider: account.provider, mode: account.mode } });
    return NextResponse.json({ account }, { status: 201, headers: NO_STORE });
  } catch (err) {
    return paymentErrorResponse(err, "payments.accounts.POST");
  }
}

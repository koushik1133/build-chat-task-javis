import { randomUUID } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { queryOne } from "@/lib/dsql";
import { resolveShareToken } from "@/lib/share-tokens";
import { PaymentBeingCheckedError, getInvoiceById, lapsedHoldCanBePaid, payLinkAmount, startLinkCheckout } from "@/lib/money/invoices";
import { toPublicInvoice } from "@/lib/money/public";
import { unsettledCharge } from "@/lib/payments/charges";
import { PaymentProviderError, PaymentsNotSetUpError } from "@/lib/payments/errors";
import { publicPayState } from "@/lib/payments/resolve";
import { signSimulatedBody } from "@/lib/payments/simulated";
import { processWebhook } from "@/lib/payments/webhook";
import { paramToken, parseBody, publicRateLimit } from "@/lib/money/http";

export const runtime = "nodejs";

/** A link may collect part of the balance (an instalment): the pending row written with the link holds the amount. */
async function linkAmount(invoiceId: string, token: string, outstanding: number): Promise<{ amount: number; providerRef: string | null }> {
  const row = await queryOne<{ amount_minor: string; provider_ref: string; status: string }>(
    `SELECT amount_minor, provider_ref, status FROM invoice_payments WHERE invoice_id = $1 AND provider = 'simulated' AND provider_ref = $2 LIMIT 1`,
    [invoiceId, `sim_${token.slice(0, 24)}`]
  );
  return row && row.status !== "succeeded" ? { amount: Math.min(Number(row.amount_minor), outstanding), providerRef: row.provider_ref } : { amount: outstanding, providerRef: null };
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const limited = await publicRateLimit(req, "pay");
  if (limited) return limited;
  try {
    const token = await paramToken(ctx);
    const share = await resolveShareToken("pay", token);
    if (!share) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const inv = await getInvoiceById(share.entity_id);
    if (!inv) return NextResponse.json({ error: "not_found" }, { status: 404 });
    // A void invoice keeps its amount only for a lapsed hold, which a late payment reopens and settles (or refunds).
    // Any other one is closed: nothing is asked for.
    const closed = inv.status === "void" && !(await lapsedHoldCanBePaid(share.user_id, inv.id));
    const outstanding = closed ? 0 : Math.max(0, inv.total_minor - inv.paid_minor - inv.credited_minor);
    const pay = await publicPayState(share.user_id, inv.currency);
    const amount = pay.simulated ? (await linkAmount(inv.id, token, outstanding)).amount : outstanding > 0 ? await payLinkAmount(inv.id, token, outstanding) : 0;
    return NextResponse.json({
      // Pay links are handed to anonymous buyers too, whose address may match a customer on file: the name on file is not theirs to see.
      invoice: { ...(await toPublicInvoice(inv, share.user_id)), contact_name: null },
      provider: pay.provider,
      simulated: pay.simulated,
      // A real provider refuses a checkout for any void invoice.
      can_pay: pay.checkout && (inv.status !== "void" || (pay.simulated && !closed)),
      checking: outstanding > 0 && (await unsettledCharge(share.user_id, inv.id)),
      outstanding_minor: amount,
    });
  } catch (err) {
    console.error("[p.pay.GET]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

const Body = z.union([z.object({ outcome: z.enum(["success", "failure"]) }).strict(), z.object({ action: z.literal("checkout") }).strict()]);

/**
 * `{ action: "checkout" }` opens the provider's page on the workspace's own account and answers with its `url`.
 * `{ outcome }` is the simulated checkout: it builds a provider event, signs it exactly like an external webhook
 * would be, and runs it through the same verified path. The workspace always comes from the link's own token.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const limited = await publicRateLimit(req, "pay-sim", 20);
  if (limited) return limited;
  try {
    const token = await paramToken(ctx);
    const share = await resolveShareToken("pay", token);
    if (!share) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, Body, 1_024);
    if (!body.ok) return body.res;
    const inv = await getInvoiceById(share.entity_id);
    if (!inv) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const pay = await publicPayState(share.user_id, inv.currency);
    if ("action" in body.data) {
      if (pay.simulated) return NextResponse.json({ error: "simulated" }, { status: 400 });
      const out = await startLinkCheckout(share.user_id, inv.id, token);
      return NextResponse.json({ url: out.url });
    }
    if (!pay.simulated) return NextResponse.json({ error: "not_simulated" }, { status: 400 });
    if (inv.status === "void" && !(await lapsedHoldCanBePaid(share.user_id, inv.id))) return NextResponse.json({ error: "not_payable" }, { status: 409 });
    if (await unsettledCharge(share.user_id, inv.id)) throw new PaymentBeingCheckedError();
    const outstanding = Math.max(0, inv.total_minor - inv.paid_minor - inv.credited_minor);
    const link = await linkAmount(inv.id, token, outstanding);
    const pending = link.providerRef
      ? { provider_ref: link.providerRef }
      : await queryOne<{ provider_ref: string | null }>(
          `SELECT provider_ref FROM invoice_payments WHERE invoice_id = $1 AND provider = 'simulated' ORDER BY created_at DESC LIMIT 1`,
          [inv.id]
        );
    const raw = JSON.stringify({
      type: body.data.outcome === "success" ? "payment.succeeded" : "payment.failed",
      event_id: `sim_evt_${randomUUID()}`,
      provider_ref: pending?.provider_ref ?? `sim_${token.slice(0, 24)}`,
      invoice_id: inv.id,
      amount_minor: link.amount,
      currency: inv.currency,
    });
    const headers = new Headers({ "x-simulated-signature": signSimulatedBody(raw) });
    const out = await processWebhook("simulated", raw, headers, { dataId: share.user_id });
    if (out.status !== 200) return NextResponse.json(out.body, { status: out.status });
    const fresh = await getInvoiceById(inv.id);
    return NextResponse.json({ ok: true, status: fresh?.status ?? inv.status, invoice: fresh ? { ...(await toPublicInvoice(fresh, share.user_id)), contact_name: null } : null });
  } catch (err) {
    if (err instanceof PaymentBeingCheckedError || err instanceof PaymentsNotSetUpError) return NextResponse.json({ error: err.code }, { status: 409 });
    if (err instanceof PaymentProviderError) {
      console.warn(`[p.pay.POST] checkout not opened: ${err.code}`);
      return NextResponse.json({ error: "payment_unavailable" }, { status: 503 });
    }
    if (err instanceof Error && err.name === "Error" && /^(Invoice|Nothing outstanding)/.test(err.message)) return NextResponse.json({ error: "not_payable" }, { status: 409 });
    console.error("[p.pay.POST]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

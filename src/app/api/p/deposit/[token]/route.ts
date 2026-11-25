import { randomUUID } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { paramToken, parseBody, publicRateLimit } from "@/lib/money/http";
import { businessName } from "@/lib/money/quotes";
import { publicPayState } from "@/lib/payments/resolve";
import { signSimulatedBody } from "@/lib/payments/simulated";
import { processWebhook } from "@/lib/payments/webhook";
import { DEPOSIT_REF_PREFIX, depositCheckout, getDeposit, type DepositDTO } from "@/lib/payment-plans/deposits";
import { PayFlexError } from "@/lib/payment-plans/errors";
import { PaymentProviderError } from "@/lib/payments/errors";
import { resolveShareToken } from "@/lib/share-tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

async function view(dataId: string, d: DepositDTO) {
  const pay = await publicPayState(dataId, d.currency);
  const open = d.status === "pending" && (!d.expires_at || new Date(d.expires_at).getTime() > Date.now());
  return {
    business: await businessName(dataId), label: d.label, amount_minor: d.amount_minor, currency: d.currency, refundable: d.refundable, cutoff_hours: d.cutoff_hours,
    status: d.paid_at ? "paid" : open ? "pending" : "closed", provider: pay.provider, simulated: pay.simulated, can_pay: pay.checkout,
  };
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "deposit");
  if (limited) return limited;
  try {
    const share = await resolveShareToken("deposit", await paramToken(ctx));
    const d = share ? await getDeposit(share.user_id, share.entity_id) : null;
    if (!share || !d) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ deposit: await view(share.user_id, d) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[p.deposit.GET]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

const Body = z.object({ outcome: z.enum(["success", "failure"]).optional() }).strict();

/** POST: start the hosted checkout. With the simulated provider `outcome` runs a signed event through the webhook path. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "deposit-pay", 20);
  if (limited) return limited;
  try {
    const token = await paramToken(ctx);
    const share = await resolveShareToken("deposit", token);
    if (!share) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, Body, 1_024);
    if (!body.ok) return body.res;
    const out = await depositCheckout(share.user_id, share.entity_id, token);
    if (out.url) return NextResponse.json({ url: out.url });
    const d = await getDeposit(share.user_id, share.entity_id);
    if (!d) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const raw = JSON.stringify({
      type: body.data.outcome === "failure" ? "payment.failed" : "payment.succeeded", event_id: `sim_evt_${randomUUID()}`, provider_ref: `sim_${token.slice(0, 24)}`,
      invoice_id: `${DEPOSIT_REF_PREFIX}${d.id}`, amount_minor: d.amount_minor, currency: d.currency,
    });
    const res = await processWebhook("simulated", raw, new Headers({ "x-simulated-signature": signSimulatedBody(raw) }), { dataId: share.user_id });
    if (res.status !== 200) return NextResponse.json({ error: "payment_failed" }, { status: res.status });
    const fresh = await getDeposit(share.user_id, share.entity_id);
    return NextResponse.json({ ok: true, deposit: await view(share.user_id, fresh ?? d) });
  } catch (err) {
    if (err instanceof PayFlexError) return NextResponse.json({ error: err.code }, { status: err.status });
    if (err instanceof PaymentProviderError) return NextResponse.json({ error: "not_available" }, { status: 503 });
    console.error("[p.deposit.POST]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

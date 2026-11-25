import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, paramToken, parseBody, publicRateLimit } from "@/lib/money/http";
import { businessName } from "@/lib/money/quotes";
import { PayFlexError } from "@/lib/payment-plans/errors";
import { openCardPage } from "@/lib/payment-plans/cards";
import { acceptPlan, getPlan, nextPayUrl, payOffPlan, planConsentText, type PlanDTO } from "@/lib/payment-plans/plans";
import { canSaveFor, capabilities } from "@/lib/payments/resolve";
import { finishSetup } from "@/lib/payments/setups";
import { appOrigin, resolveShareToken, sharePath } from "@/lib/share-tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

async function view(dataId: string, p: PlanDTO, lang: string | null) {
  const pay = await capabilities(dataId, p.currency);
  const save = p.contact_id ? await canSaveFor(dataId, p.currency, p.contact_id) : { supported: false, reason: "no_customer" };
  return {
    business: await businessName(dataId), invoice_number: p.invoice_number, status: p.status, total_minor: p.total_minor, paid_minor: p.paid_minor, remaining_minor: p.remaining_minor, currency: p.currency, autopay: p.autopay,
    instalments: p.instalments.map((i) => ({ seq: i.seq, due_at: i.due_at, amount_minor: i.amount_minor, due_minor: i.due_minor, status: i.status })),
    consent_text: p.status === "proposed" ? await planConsentText(dataId, p, lang) : p.consent_text,
    simulated: pay.simulated, can_pay: pay.checkout.supported, can_save: save.supported, save_reason: save.reason,
  };
}

const langOf = (v: string | null): string | null => (v && /^[a-zA-Z-]{2,10}$/.test(v) ? v : null);

export async function GET(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "instalments");
  if (limited) return limited;
  try {
    const share = await resolveShareToken("payment_plan", await paramToken(ctx));
    const plan = share ? await getPlan(share.user_id, share.entity_id) : null;
    if (!share || !plan) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ plan: await view(share.user_id, plan, langOf(req.nextUrl.searchParams.get("lang"))) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[p.instalments.GET]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), consent: z.literal(true), autopay: z.boolean(), lang: z.string().max(10).optional(), simulate: z.enum(["ok", "decline"]).optional() }).strict(),
  z.object({ action: z.literal("finish"), setup: z.string().uuid() }).strict(),
  z.object({ action: z.literal("pay_off") }).strict(),
  z.object({ action: z.literal("pay_next") }).strict(),
]);

async function needsCardPage(dataId: string, planId: string): Promise<boolean> {
  const p = await getPlan(dataId, planId);
  return p ? !(await capabilities(dataId, p.currency)).simulated : false;
}

/** The text agreed to here is stored with the setup; the plan is accepted with it once the provider has the card. */
async function acceptOnCardPage(dataId: string, planId: string, evidence: { lang: string | null; ip: string | null; ua: string | null }, returnUrl: string): Promise<string> {
  const p = await getPlan(dataId, planId);
  if (!p || p.status !== "proposed") throw new PayFlexError("wrong_state", "This plan can no longer be agreed to", 409);
  if (!p.contact_id) throw new PayFlexError("no_contact", "This invoice has no customer to save a card for", 409);
  const { url } = await openCardPage(dataId, { purpose: "plan", targetId: planId, contactId: p.contact_id, currency: p.currency, maxMinor: p.total_minor, returnUrl, consentText: await planConsentText(dataId, p, evidence.lang), evidence });
  return url;
}

/** POST { action: accept | finish | pay_off | pay_next }. Agreeing with a real card goes through the provider's page (`pay_url`). Amounts and dates always come from the stored plan. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "instalments-act", 15);
  if (limited) return limited;
  try {
    const token = await paramToken(ctx);
    const share = await resolveShareToken("payment_plan", token);
    if (!share) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, Body, 1_024);
    if (!body.ok) return body.res;
    const a = body.data;
    const lang = a.action === "accept" ? langOf(a.lang ?? null) : null;
    let payUrl: string | null = null;
    if (a.action === "finish") {
      const res = await finishSetup(share.user_id, a.setup, { purpose: "plan", targetId: share.entity_id });
      if (!res) return NextResponse.json({ error: "not_found" }, { status: 404 });
      if (res.status === "failed") return NextResponse.json({ error: res.error ?? "setup_failed" }, { status: res.error === "card_declined" ? 402 : 409 });
    } else if (a.action === "accept" && a.autopay && (await needsCardPage(share.user_id, share.entity_id))) {
      payUrl = await acceptOnCardPage(share.user_id, share.entity_id, { lang, ip: clientIp(req), ua: req.headers.get("user-agent") }, `${appOrigin()}${sharePath("payment_plan", token)}`);
    } else if (a.action === "accept") payUrl = (await acceptPlan(share.user_id, share.entity_id, { autopay: a.autopay, simulate: a.simulate, lang, ip: clientIp(req), ua: req.headers.get("user-agent") })).pay_url;
    else if (a.action === "pay_off") await payOffPlan(share.user_id, share.entity_id);
    else payUrl = await nextPayUrl(share.user_id, share.entity_id);
    const plan = await getPlan(share.user_id, share.entity_id);
    if (!plan) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true, plan: await view(share.user_id, plan, lang), pay_url: payUrl });
  } catch (err) {
    if (err instanceof PayFlexError) return NextResponse.json({ error: err.code }, { status: err.status });
    console.error("[p.instalments.POST]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

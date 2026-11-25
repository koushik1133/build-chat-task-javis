import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, paramToken, parseBody, publicRateLimit } from "@/lib/money/http";
import { businessName } from "@/lib/money/quotes";
import { beginRequestedCard, cardConsentText, consentBundle, getMethod, removeMethod, type SavedMethodDTO } from "@/lib/payment-plans/cards";
import { PayFlexError } from "@/lib/payment-plans/errors";
import { canSaveFor, capabilities } from "@/lib/payments/resolve";
import { finishSetup } from "@/lib/payments/setups";
import { appOrigin, resolveShareToken, sharePath } from "@/lib/share-tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

async function view(dataId: string, m: SavedMethodDTO, lang: string | null) {
  const business = await businessName(dataId);
  const save = m.status === "requested" ? await canSaveFor(dataId, m.currency, m.contact_id) : { supported: true, reason: null };
  return {
    business, status: m.status, label: m.label, currency: m.currency, max_charge_minor: m.max_charge_minor, charged_minor: m.charged_minor,
    consent_text: m.status === "requested" ? cardConsentText(consentBundle(lang), m, business) : m.consent_text,
    simulated: (await capabilities(dataId, m.currency)).simulated,
    can_save: save.supported, save_reason: save.reason,
  };
}
const langOf = (v: string | null): string | null => (v && /^[a-zA-Z-]{2,10}$/.test(v) ? v : null);

export async function GET(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "card");
  if (limited) return limited;
  try {
    const share = await resolveShareToken("card_request", await paramToken(ctx));
    const m = share ? await getMethod(share.user_id, share.entity_id) : null;
    if (!share || !m) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ card: await view(share.user_id, m, langOf(req.nextUrl.searchParams.get("lang"))) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[p.card.GET]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), consent: z.literal(true), lang: z.string().max(10).optional(), simulate: z.enum(["ok", "decline"]).optional() }).strict(),
  z.object({ action: z.literal("finish"), setup: z.string().uuid() }).strict(),
  z.object({ action: z.literal("remove") }).strict(),
]);

/** POST { action: save | finish | remove }. A real card is saved on the provider's page (`url`). The consent text stored is the one this route rendered, never text from the client. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const limited = await publicRateLimit(req, "card-act", 15);
  if (limited) return limited;
  try {
    const token = await paramToken(ctx);
    const share = await resolveShareToken("card_request", token);
    if (!share) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const body = await parseBody(req, Body, 1_024);
    if (!body.ok) return body.res;
    const a = body.data;
    if (a.action === "finish") {
      const res = await finishSetup(share.user_id, a.setup, { purpose: "card", targetId: share.entity_id });
      const done = res ? await getMethod(share.user_id, share.entity_id) : null;
      if (!res || !done) return NextResponse.json({ error: "not_found" }, { status: 404 });
      return NextResponse.json({ ok: true, setup: res.status, card: await view(share.user_id, done, null) });
    }
    if (a.action === "remove") return NextResponse.json({ ok: true, card: await view(share.user_id, await removeMethod(share.user_id, share.entity_id, "customer"), null) });
    const lang = langOf(a.lang ?? null);
    const out = await beginRequestedCard(share.user_id, share.entity_id, { lang, simulate: a.simulate, ip: clientIp(req), ua: req.headers.get("user-agent"), returnUrl: `${appOrigin()}${sharePath("card_request", token)}` });
    return NextResponse.json({ ok: true, url: out.url, card: await view(share.user_id, out.method, lang) });
  } catch (err) {
    if (err instanceof PayFlexError) return NextResponse.json({ error: err.code }, { status: err.status });
    console.error("[p.card.POST]", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

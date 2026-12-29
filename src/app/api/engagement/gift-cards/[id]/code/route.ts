import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { body, engScope, fail, isResponse, writeLimit } from "@/lib/engagement/http";
import { holdsTableDeposit, renewGiftCardCode } from "@/lib/engagement/giftcards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ email: z.string().trim().toLowerCase().email().max(200).nullable().optional() }).strict();

/**
 * POST { email? } → 201 { gift_card, code, emailed }. A new code for a card whose code was lost or never handed over.
 * The old code stops working. The new one is returned ONCE and emailed only when an address is given.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const scope = await engScope("billing", true);
  if (isResponse(scope)) return scope;
  const limited = await writeLimit(scope, "giftcards-code", 20);
  if (limited) return limited;
  const b = await body(req, Body, 2_000);
  if (!b.ok) return b.res;
  try {
    const id = (await ctx.params).id;
    if (await holdsTableDeposit(scope.dataId, id)) return NextResponse.json({ error: "invalid_request", detail: "This card holds a table deposit. Deal with the deposit on the reservation instead." }, { status: 409 });
    const res = await renewGiftCardCode(scope.dataId, id, b.data.email ?? null);
    if (!res) return NextResponse.json({ error: "invalid_request", detail: "This card has nothing left to spend, so it cannot get a new code." }, { status: 409 });
    await recordAudit(scope, { action: "gift_card.new_code", entity: "gift_card", entityId: id, after: { last4: res.card.code_last4, emailed: res.emailed } });
    return NextResponse.json({ gift_card: res.card, code: res.code, emailed: res.emailed }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return fail(err, "engagement.giftcards.code");
  }
}

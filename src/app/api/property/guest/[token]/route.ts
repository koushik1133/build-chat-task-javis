import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { guestView } from "@/lib/property/guest";
import { NO_STORE, propertyErrorResponse, propertyRateLimit } from "@/lib/property/http";
import { GuestRegister } from "@/lib/property/pure";
import { cancelStay, saveGuests } from "@/lib/property/stays";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [z.object({ action: z.literal("cancel"), reason: z.string().trim().max(500).nullable().optional() }).strict(), z.object({ action: z.literal("register"), guests: GuestRegister.shape.guests }).strict()]);

type Ctx = { params: Promise<{ token: string }> };

/** GET — the guest's booking. Check-in instructions only once it is paid. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await propertyRateLimit(req, "guest", 60);
    if (limited) return limited;
    const found = await guestView((await ctx.params).token);
    if (!found) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    return NextResponse.json({ stay: found.view }, { headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.guest.GET");
  }
}

/** POST — cancel under the policy, or fill in the guest register. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await propertyRateLimit(req, "guest-write", 15);
    if (limited) return limited;
    const { token } = await ctx.params;
    const found = await guestView(token);
    if (!found) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    const body = await parseBody(req, Body, 16_000);
    if (!body.ok) return body.res;
    if (body.data.action === "cancel") {
      if (!found.view.can_cancel) return NextResponse.json({ error: "conflict" }, { status: 409, headers: NO_STORE });
      await cancelStay(found.dataId, found.stayId, { reason: body.data.reason ?? null, byGuest: true });
    } else await saveGuests(found.dataId, found.stayId, { guests: body.data.guests });
    return NextResponse.json({ stay: (await guestView(token))?.view ?? null }, { headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.guest.POST");
  }
}

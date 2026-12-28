import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { paramId, parseBody, posError, posScope, posWriteLimit } from "@/lib/pos/http";
import { sendReceipt } from "@/lib/pos/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ channel: z.enum(["email", "sms"]).default("email"), to: z.string().trim().max(320).optional() }).strict();

/** POST — email or text the receipt (defaults to the attached customer). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "receipt", 30);
    if (limited) return limited;
    const body = await parseBody(req, Body, 2_000);
    if (!body.ok) return body.res;
    return NextResponse.json(await sendReceipt(scope.dataId, await paramId(ctx), body.data), { status: 202 });
  } catch (err) {
    return posError(err, "pos.sales.id.receipt.email.POST");
  }
}

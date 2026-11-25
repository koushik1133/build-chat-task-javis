import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { accountErrorResponse, limit, readBody, requireAccount } from "@/lib/security/http";
import { verifyTotp } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6 digit code.") }).strict();

/** POST — the second step after sign in. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount({ pending: true });
    await limit(`challenge:${user.id}`, 30, 3_600_000);
    const body = await readBody(req, Body);
    if (security.aal !== "aal2") await verifyTotp(user.id, security.sessionId, body.code);
    return NextResponse.json({ ok: true }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.challenge");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { accountErrorResponse, limit, readBody, requireAccount } from "@/lib/security/http";
import { redeemRecoveryCode as spendCode } from "@/lib/security/two-step";
import { RECOVERY_COOKIE, RECOVERY_GRANT_MS } from "@/lib/security/two-step-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ code: z.string().trim().min(16).max(40) }).strict();

/** POST — sign in with a single use recovery code instead of the authenticator. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount({ pending: true });
    await limit(`recovery:${user.id}`, 20, 3_600_000);
    const body = await readBody(req, Body);
    const r = await spendCode(user, security.sessionId, body.code, true);
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.recovery_code_used", entity: "account", entityId: user.id, after: { left: r.left }, req });
    const res = NextResponse.json({ ok: true, codes_left: r.left }, { headers: { "cache-control": "no-store" } });
    res.cookies.set(RECOVERY_COOKIE, "1", { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production", maxAge: Math.floor(RECOVERY_GRANT_MS / 1000) });
    return res;
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.recovery");
  }
}

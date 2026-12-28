import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { accountErrorResponse, limit, readBody, requireAccount } from "@/lib/security/http";
import { requireStepUp } from "@/lib/security/step-up";
import { finishEnrolment } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ factor_id: z.string().min(1).max(64), code: z.string().trim().regex(/^\d{6}$/, "Enter the 6 digit code.") }).strict();

/** POST — finish adding an authenticator. Recovery codes come back once, with the first one. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount();
    await limit(`enrol-verify:${user.id}`, 30, 3_600_000);
    const body = await readBody(req, Body);
    await requireStepUp({ userId: user.id, orgId: "" }, "two_step_change");
    const r = await finishEnrolment(user, security.sessionId, body.factor_id, body.code);
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.two_step_on", entity: "account", entityId: user.id, req });
    return NextResponse.json({ ok: true, recovery_codes: r.recoveryCodes }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.verify");
  }
}

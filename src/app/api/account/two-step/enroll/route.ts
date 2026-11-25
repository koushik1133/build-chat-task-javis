import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { accountErrorResponse, limit, readBody, requireAccount } from "@/lib/security/http";
import { requireStepUp } from "@/lib/security/step-up";
import { AccountError, startEnrolment } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ name: z.string().trim().max(40).optional() }).strict();

/** POST — start adding an authenticator: QR image plus the key to type by hand. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount();
    await limit(`enrol:${user.id}`, 10, 3_600_000);
    const body = await readBody(req, Body);
    // A borrowed or stolen session must not be able to lock the owner out with its own authenticator.
    await requireStepUp({ userId: user.id, orgId: "" }, "two_step_change");
    if (security.hasFactor && security.aal !== "aal2") throw new AccountError("remove_lost_first", 409, "You signed in with a recovery code. Remove the lost authenticator first.");
    return NextResponse.json(await startEnrolment(user.id, body.name ?? ""), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.enroll");
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { accountErrorResponse, limit, readBody, requireAccount } from "@/lib/security/http";
import { helpfulWorkspaces, requestReset } from "@/lib/security/reset";
import { AccountError } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — workspaces that can help someone who lost their authenticator. */
export async function GET() {
  try {
    const { user } = await requireAccount({ pending: true });
    return NextResponse.json({ workspaces: await helpfulWorkspaces(user.id) }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.reset-request.GET");
  }
}

const Body = z.object({ org_id: z.string().min(1).max(64) }).strict();

/** POST — ask one workspace's administrators to remove my authenticator. */
export async function POST(req: NextRequest) {
  try {
    const { user, security } = await requireAccount({ pending: true });
    if (!security.hasFactor) throw new AccountError("not_enabled", 409, "Two step sign in is not on for this account.");
    await limit(`reset-request:${user.id}`, 3, 86_400_000);
    const body = await readBody(req, Body);
    await requestReset({ id: user.id, email: user.email ?? null }, body.org_id);
    void recordAudit({ dataId: user.id, userId: user.id, email: user.email ?? null }, { action: "account.two_step_reset_requested", entity: "account", entityId: user.id, after: { org: body.org_id }, req });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return accountErrorResponse(err, "account.two-step.reset-request.POST");
  }
}

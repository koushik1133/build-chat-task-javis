import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { queryOne, transaction, withRetry } from "@/lib/dsql";
import { accountErrorResponse, limit, readBody } from "@/lib/security/http";
import { sendSecurityEmail } from "@/lib/security/emails";
import { requireStepUp } from "@/lib/security/step-up";
import { AccountError } from "@/lib/security/two-step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ membership_id: z.string().min(1).max(64) }).strict();

/**
 * POST — hand a client workspace to another member. A personal workspace cannot change hands: its records belong to its
 * creator's account id.
 */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "team", edit: true });
    if (scope.role !== "owner") throw new AccountError("forbidden", 403, "Only the workspace owner can transfer ownership.");
    if (scope.dataId !== scope.orgId) throw new AccountError("not_transferable", 409, "A personal workspace cannot be transferred. Its records belong to the account that created it.");
    await limit(`transfer:${scope.userId}`, 10, 3_600_000);
    const body = await readBody(req, Body);
    await requireStepUp(scope, "owner_transfer");
    const target = await queryOne<{ id: string; user_id: string | null; role: string; invited_email: string | null }>(
      `SELECT id, user_id, role, invited_email FROM memberships WHERE id = $1 AND org_id = $2 AND status = 'active'`,
      [body.membership_id, scope.orgId]
    );
    if (!target?.user_id) throw new AccountError("not_found", 404, "That member is not in this workspace.");
    if (target.user_id === scope.userId || target.role === "owner") throw new AccountError("already_owner", 409, "That person is already an owner.");
    await withRetry(() =>
      transaction(async (client) => {
        const mine = await client.query(`UPDATE memberships SET role = 'admin', updated_at = NOW() WHERE org_id = $1 AND user_id = $2 AND role = 'owner' AND status = 'active' RETURNING id`, [scope.orgId, scope.userId]);
        const theirs = await client.query(`UPDATE memberships SET role = 'owner', updated_at = NOW() WHERE id = $1 AND org_id = $2 AND status = 'active' AND role <> 'owner' RETURNING id`, [target.id, scope.orgId]);
        if (mine.rowCount !== 1 || theirs.rowCount !== 1) throw new AccountError("changed", 409, "The team changed while you were doing this. Reload and try again.");
      })
    );
    await recordAudit(scope, { action: "security.ownership_transferred", entity: "member", entityId: target.user_id, before: { owner: scope.userId }, after: { owner: target.user_id }, req });
    const vars = { workspace: scope.orgName, member: target.invited_email ?? "another member" };
    if (scope.email) await sendSecurityEmail(scope.userId, scope.email, "ownerTransferred", vars);
    if (target.invited_email) await sendSecurityEmail(target.user_id, target.invited_email, "ownerTransferred", vars);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return accountErrorResponse(err, "team.transfer-ownership");
  }
}

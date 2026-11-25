import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { requireAdminAuth } from "./admin-auth";
import { sendSecurityEmail } from "./emails";
import { AccountError, adminResetFactors } from "./two-step";
import { resetRefusal } from "./two-step-policy";

/**
 * Help for someone who lost their authenticator and codes. They ask one workspace after proving the first factor; only
 * then can an administrator of that workspace remove the factor. An administrator alone can never reach someone else's
 * account, which may hold other workspaces' data.
 */
const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;

/** Workspaces that can help: active membership, not as its owner. */
export async function helpfulWorkspaces(userId: string): Promise<Array<{ id: string; name: string }>> {
  return query<{ id: string; name: string }>(
    `SELECT o.id, o.name FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = $1 AND m.status = 'active' AND m.role <> 'owner' ORDER BY o.name LIMIT 20`,
    [userId]
  );
}

export async function requestReset(user: { id: string; email: string | null }, orgId: string): Promise<void> {
  const org = await queryOne<{ owner_user_id: string; name: string }>(
    `SELECT o.owner_user_id, o.name FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = $1 AND m.org_id = $2 AND m.status = 'active' AND m.role <> 'owner'`,
    [user.id, orgId]
  );
  if (!org) throw new AccountError("not_found", 404, "That workspace cannot help with this.");
  const id = randomUUID();
  await withRetry(async () => {
    await query(`UPDATE two_step_reset_requests SET status = 'replaced' WHERE user_id = $1 AND member_user_id = $2 AND status = 'pending'`, [org.owner_user_id, user.id]);
    await query(`INSERT INTO two_step_reset_requests (id, user_id, member_user_id, member_email, status, expires_at) VALUES ($1, $2, $3, $4, 'pending', $5) ON CONFLICT (id) DO NOTHING`, [id, org.owner_user_id, user.id, user.email, new Date(Date.now() + REQUEST_TTL_MS).toISOString()]);
  });
  void emitEvent(org.owner_user_id, { type: "account.two_step_reset_requested", entity: "member", entityId: user.id, data: { email: user.email } });
  if (user.email) await sendSecurityEmail(user.id, user.email, "resetRequested", { workspace: org.name });
}

export interface MemberSecurity {
  membership_id: string;
  email: string | null;
  role: string;
  two_step: boolean;
  reset_requested_at: string | null;
}

export async function listMemberSecurity(orgId: string, dataId: string): Promise<MemberSecurity[]> {
  const rows = await query<{ id: string; invited_email: string | null; role: string; enabled: string | null; requested: string | null }>(
    `SELECT m.id, m.invited_email, m.role, a.two_step_enabled_at AS enabled,
            (SELECT MAX(r.created_at) FROM two_step_reset_requests r WHERE r.user_id = $2 AND r.member_user_id = m.user_id AND r.status = 'pending' AND r.expires_at > NOW()) AS requested
       FROM memberships m LEFT JOIN account_security a ON a.user_id = m.user_id
      WHERE m.org_id = $1 AND m.status = 'active' AND m.user_id IS NOT NULL ORDER BY m.role, m.invited_email LIMIT 500`,
    [orgId, dataId]
  );
  return rows.map((r) => ({ membership_id: r.id, email: r.invited_email, role: r.role, two_step: Boolean(r.enabled), reset_requested_at: r.requested }));
}

/** Admin reset of one member, on that member's live request. The request is claimed so it works once. */
export async function adminReset(
  scope: { userId: string; orgId: string; orgName: string; dataId: string; role: string },
  membershipId: string
): Promise<{ memberUserId: string; removed: number }> {
  const target = await queryOne<{ user_id: string | null; role: string; invited_email: string | null }>(
    `SELECT user_id, role, invited_email FROM memberships WHERE id = $1 AND org_id = $2 AND status = 'active'`,
    [membershipId, scope.orgId]
  );
  if (!target?.user_id) throw new AccountError("not_found", 404, "That member is not in this workspace.");
  const request = await queryOne<{ id: string; member_email: string | null }>(
    `SELECT id, member_email FROM two_step_reset_requests WHERE user_id = $1 AND member_user_id = $2 AND status = 'pending' AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1`,
    [scope.dataId, target.user_id]
  );
  const refusal = resetRefusal({ actorUserId: scope.userId, actorRole: scope.role, targetUserId: target.user_id, targetRole: target.role, hasLiveRequest: Boolean(request) });
  if (refusal === "self") throw new AccountError("self", 403, "You cannot reset your own two step sign in here.");
  if (refusal === "owner") throw new AccountError("owner", 403, "The workspace owner's two step sign in cannot be reset by others.");
  if (refusal === "above_role") throw new AccountError("above_role", 403, "You cannot reset someone at or above your own role.");
  if (refusal === "no_request" || !request) throw new AccountError("no_request", 409, "The member has to ask for this first, from the two step screen after signing in.");
  requireAdminAuth(); // refuse before claiming anything
  const claimed = await withRetry(() =>
    query<{ id: string }>(`UPDATE two_step_reset_requests SET status = 'done', decided_by = $3, decided_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'pending' AND expires_at > NOW() RETURNING id`, [request.id, scope.dataId, scope.userId])
  );
  if (claimed.length !== 1) throw new AccountError("no_request", 409, "This request was already handled.");
  let removed: number;
  try {
    removed = await adminResetFactors(target.user_id);
  } catch (err) {
    await query(`UPDATE two_step_reset_requests SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = $1 AND user_id = $2 AND status = 'done'`, [request.id, scope.dataId]).catch(() => undefined);
    throw err;
  }
  void emitEvent(scope.dataId, { type: "account.two_step_reset", entity: "member", entityId: target.user_id, data: { by: scope.userId } });
  const email = request.member_email ?? target.invited_email;
  if (email) await sendSecurityEmail(target.user_id, email, "resetDone", { workspace: scope.orgName });
  return { memberUserId: target.user_id, removed };
}

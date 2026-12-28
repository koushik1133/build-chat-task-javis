import { query, queryOne } from "@/lib/dsql";
import { DEFAULT_MATRIX, applyOverrides, isRole } from "@/lib/auth/roles";
import { SpendError } from "./errors";
import { staffForUser } from "./people";
import { isOwnClaim, getClaim, type Viewer } from "./store";
import { mayDecide } from "./pure";

/**
 * Who decides an expense claim when an assistant proposed the decision. The person who approved the proposal is the
 * approver, with exactly the rights they have on the claim screen: an API key, an automatic run or the claimant
 * can never approve a claim this way.
 */
export async function approverAsViewer(dataId: string, approverId: string | null | undefined): Promise<Viewer> {
  const id = approverId?.trim();
  if (!id || id.includes(":")) throw new SpendError(403, "A person who may approve this claim has to approve it in KernelHub.");
  const m = await queryOne<{ org_id: string; role: string }>(
    `SELECT m.org_id, m.role FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE o.owner_user_id = $1 AND m.user_id = $2 AND m.status = 'active' LIMIT 1`,
    [dataId, id]
  );
  if (!m) throw new SpendError(403, "You are not a member of this workspace.");
  const role = isRole(m.role) ? m.role : "viewer";
  let canEditBilling = Boolean(DEFAULT_MATRIX[role].billing.view && DEFAULT_MATRIX[role].billing.edit);
  if (role !== "owner") {
    const rows = await query<{ area: string; can_view: boolean | null; can_edit: boolean | null }>(`SELECT area, can_view, can_edit FROM role_area_overrides WHERE org_id = $1 AND role = $2 AND area = 'billing'`, [m.org_id, role]).catch(() => []);
    // Same clamping as requireScope: a viewer is never given edit.
    canEditBilling = applyOverrides(role, rows).billing.edit;
  }
  const staff = await staffForUser(dataId, m.org_id, id).catch(() => null);
  return { userId: id, role, canEditBilling, staffId: staff?.id ?? null };
}

/** Throws SpendError 403 unless `approverId` may decide this claim right now. A missing claim is left to the decision itself. */
export async function assertMayApproveClaim(dataId: string, claimId: string, approverId: string | null | undefined): Promise<Viewer> {
  const viewer = await approverAsViewer(dataId, approverId);
  const claim = await getClaim(dataId, claimId);
  if (!claim) return viewer;
  if (isOwnClaim(claim, viewer)) throw new SpendError(403, "You cannot approve your own claim.");
  if (!mayDecide(claim.approver_user_ids, viewer, claim.claimant_user_id)) throw new SpendError(403, "You are not an approver for this step.");
  return viewer;
}

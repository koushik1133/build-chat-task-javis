import { SpendError } from "./errors";
import { canViewClaim, getClaim, isOwnClaim, type Viewer } from "./store";
import type { ClaimDTO } from "./types";

/** Claim-level rights on top of the area check in spendContext(). 404 (not 403) for claims the caller may not see. */

export async function viewableClaim(dataId: string, id: string, viewer: Viewer): Promise<ClaimDTO> {
  const c = await getClaim(dataId, id);
  if (!c || !(await canViewClaim(dataId, c, viewer))) throw new SpendError(404, "Claim not found.");
  return c;
}

/** The claimant (or finance) may change their own claim; drafts only unless `anyStatus`. */
export async function editableClaim(dataId: string, id: string, viewer: Viewer, opts: { anyStatus?: boolean } = {}): Promise<ClaimDTO> {
  const c = await viewableClaim(dataId, id, viewer);
  if (!isOwnClaim(c, viewer) && !viewer.canEditBilling) throw new SpendError(403, "Only the claimant or finance can change this claim.");
  if (!opts.anyStatus && c.status !== "draft") throw new SpendError(409, "Only draft claims can be changed.");
  return c;
}

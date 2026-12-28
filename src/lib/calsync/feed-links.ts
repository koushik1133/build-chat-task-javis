import { query, queryOne } from "@/lib/dsql";
import { applyOverrides, isRole } from "@/lib/auth/roles";

/**
 * Private calendar subscription links. Each one belongs to the person who made it: it stops when they make a new one,
 * and stops working when they leave the workspace.
 */

export const FEED_LINK_DAYS = 365;

/** How the maker is noted on the link (`share_tokens.recipient`). */
export function feedLinkOwner(userId: string): string {
  return `member:${userId}`.toLowerCase();
}

/** Turn off this person's earlier link for the same calendar, and any old link that names nobody. */
export async function revokeEarlierFeedLinks(dataId: string, entityId: string, userId: string): Promise<void> {
  await query(
    `UPDATE share_tokens SET revoked_at = NOW()
      WHERE user_id = $1 AND kind = 'calfeed' AND entity_id = $2 AND revoked_at IS NULL AND (recipient IS NULL OR recipient = $3)`,
    [dataId, entityId, feedLinkOwner(userId)]
  );
}

/** Links made before they named a person cannot be traced to whoever is leaving, so all of them go. */
export async function revokeUnnamedFeedLinks(dataId: string): Promise<void> {
  await query(`UPDATE share_tokens SET revoked_at = NOW() WHERE user_id = $1 AND kind = 'calfeed' AND recipient IS NULL AND revoked_at IS NULL`, [dataId]).catch((err) =>
    console.error("[calfeed] could not turn off old links:", err)
  );
}

/** False when the person who made the link may no longer see this workspace's calendar. */
export async function feedLinkStillAllowed(dataId: string, recipient: string | null): Promise<boolean> {
  if (!recipient?.startsWith("member:")) return true;
  const userId = recipient.slice("member:".length);
  if (userId === dataId.toLowerCase()) return true;
  const m = await queryOne<{ role: string; org_id: string }>(
    `SELECT m.role, m.org_id FROM memberships m JOIN organizations o ON o.id = m.org_id
      WHERE o.owner_user_id = $1 AND LOWER(m.user_id) = $2 AND m.status = 'active' LIMIT 1`,
    [dataId, userId]
  );
  if (!m) return false;
  const role = isRole(m.role) ? m.role : "viewer";
  if (role === "owner") return true;
  const overrides = await query<{ area: string; can_view: boolean | null; can_edit: boolean | null }>(
    `SELECT area, can_view, can_edit FROM role_area_overrides WHERE org_id = $1 AND role = $2`,
    [m.org_id, role]
  );
  return applyOverrides(role, overrides).calendar.view;
}

import { query, queryOne } from "@/lib/dsql";
import { isWorkspaceMember } from "@/lib/auth/members";
import { parseStages } from "./types";

/** Ids that arrive in a request body must belong to the caller's org. Returns a message for the first that does not. */

export interface RefCheck {
  contactId?: string | null;
  memberId?: string | null;
  bookingTypeSlug?: string | null;
  sequenceId?: string | null;
  pipelineId?: string | null;
  stageId?: string | null;
}

export async function orgIdsBelong(dataId: string, refs: RefCheck): Promise<string | null> {
  if (refs.contactId && !(await queryOne(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`, [dataId, refs.contactId]))) return "Contact not found";
  if (refs.memberId && !(await isWorkspaceMember(dataId, refs.memberId))) return "That person is not a member of this workspace";
  if (refs.bookingTypeSlug && !(await queryOne(`SELECT id FROM booking_types WHERE user_id = $1 AND slug = $2 AND active = TRUE`, [dataId, refs.bookingTypeSlug]))) return "Booking type not found";
  if (refs.sequenceId && !(await queryOne(`SELECT id FROM sequences WHERE user_id = $1 AND id = $2`, [dataId, refs.sequenceId]))) return "Sequence not found";
  if (refs.pipelineId) {
    const p = await queryOne<{ stages: string }>(`SELECT stages FROM sales_pipelines WHERE user_id = $1 AND id = $2 AND archived_at IS NULL`, [dataId, refs.pipelineId]);
    if (!p) return "Pipeline not found";
    if (refs.stageId && !parseStages(p.stages).some((s) => s.id === refs.stageId)) return "Stage not found";
  } else if (refs.stageId) return "Choose a pipeline for that stage";
  return null;
}

export interface SalesMember {
  user_id: string;
  label: string;
  staff_id: string | null;
}

/** Active logins of the workspace, labelled by their staff profile when they have one. */
export async function salesMembers(dataId: string): Promise<SalesMember[]> {
  const rows = await query<{ user_id: string; role: string; email: string | null; name: string | null; staff_id: string | null }>(
    `SELECT m.user_id, m.role, m.invited_email AS email, s.display_name AS name, s.id AS staff_id
       FROM memberships m JOIN organizations o ON o.id = m.org_id
       LEFT JOIN staff_profiles s ON s.membership_id = m.id AND s.user_id = o.owner_user_id AND s.active = TRUE
      WHERE o.owner_user_id = $1 AND m.status = 'active' AND m.user_id IS NOT NULL ORDER BY m.created_at ASC LIMIT 300`,
    [dataId]
  );
  const out = new Map<string, SalesMember>();
  for (const r of rows) if (!out.has(r.user_id)) out.set(r.user_id, { user_id: r.user_id, label: r.name ?? r.email ?? (r.role === "owner" ? "Owner" : `Member ${r.user_id.slice(0, 6)}`), staff_id: r.staff_id });
  if (!out.has(dataId)) {
    const org = await queryOne<{ kind: string | null }>(`SELECT kind FROM organizations WHERE owner_user_id = $1 LIMIT 1`, [dataId]);
    if (org && org.kind !== "client") out.set(dataId, { user_id: dataId, label: "Owner", staff_id: null });
  }
  return [...out.values()];
}

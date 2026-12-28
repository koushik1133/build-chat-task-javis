import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { orgTimezone } from "@/lib/calendar/booking";
import { zonedParts } from "@/lib/calendar/slots";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { tableExists } from "@/lib/table-exists";
import { salesMembers } from "./refs";

/** Round robin owner assignment: whoever is available and has waited longest. */

/**
 * Members of the pool who can take a lead now: still in the workspace, not on
 * approved leave today, and, when the rota has shifts today, on shift now. If
 * nobody is on shift the rota is ignored rather than leaving the lead alone.
 */
export async function availableMembers(dataId: string, pool: ReadonlyArray<string>, now = new Date()): Promise<string[]> {
  const members = (await salesMembers(dataId)).filter((m) => pool.includes(m.user_id));
  const staffIds = members.flatMap((m) => (m.staff_id ? [m.staff_id] : []));
  if (staffIds.length === 0) return members.map((m) => m.user_id);
  const p = zonedParts(now, await orgTimezone(dataId));
  const today = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  const away = new Set<string>();
  if (await tableExists("leave_requests")) {
    const rows = await query<{ staff_id: string }>(`SELECT staff_id FROM leave_requests WHERE user_id = $1 AND status = 'approved' AND staff_id = ANY($2) AND starts_on <= $3::date AND ends_on >= $3::date`, [dataId, staffIds, today]);
    for (const r of rows) away.add(r.staff_id);
  }
  const present = members.filter((m) => !m.staff_id || !away.has(m.staff_id));
  if (!(await tableExists("shifts"))) return present.map((m) => m.user_id);
  const shifts = await query<{ staff_id: string; starts_at: string | Date; ends_at: string | Date }>(
    `SELECT staff_id, starts_at, ends_at FROM shifts WHERE user_id = $1 AND staff_id = ANY($2) AND status IN ('published', 'confirmed') AND starts_at < $3 AND ends_at > $4`,
    [dataId, staffIds, new Date(now.getTime() + 12 * 3_600_000).toISOString(), new Date(now.getTime() - 12 * 3_600_000).toISOString()]
  );
  if (shifts.length === 0) return present.map((m) => m.user_id);
  const on = new Set(shifts.filter((s) => new Date(s.starts_at) <= now && new Date(s.ends_at) > now).map((s) => s.staff_id));
  const working = present.filter((m) => m.staff_id && on.has(m.staff_id));
  return (working.length ? working : present).map((m) => m.user_id);
}

/** Take the next turn. The count is the compare-and-set token, so two leads at once go to two people. */
export async function takeTurn(dataId: string, candidates: ReadonlyArray<string>): Promise<string | null> {
  for (let attempt = 0; attempt < 6 && candidates.length > 0; attempt++) {
    const rows = await query<{ member_user_id: string; assigned_count: number }>(`SELECT member_user_id, assigned_count FROM lead_rotation WHERE user_id = $1 AND member_user_id = ANY($2) ORDER BY last_assigned_at ASC, member_user_id ASC`, [dataId, [...candidates]]);
    const known = new Set(rows.map((r) => r.member_user_id));
    const fresh = candidates.find((c) => !known.has(c));
    if (fresh) {
      const ins = await queryOne<{ member_user_id: string }>(`INSERT INTO lead_rotation (user_id, member_user_id, last_assigned_at, assigned_count) VALUES ($1, $2, NOW(), 1) ON CONFLICT (user_id, member_user_id) DO NOTHING RETURNING member_user_id`, [dataId, fresh]);
      if (ins) return fresh;
      continue;
    }
    const next = rows[0];
    const won = await withRetry(() =>
      queryOne<{ member_user_id: string }>(`UPDATE lead_rotation SET last_assigned_at = clock_timestamp(), assigned_count = assigned_count + 1 WHERE user_id = $1 AND member_user_id = $2 AND assigned_count = $3 RETURNING member_user_id`, [dataId, next.member_user_id, next.assigned_count])
    );
    if (won) return next.member_user_id;
  }
  return null;
}

/** Give an unowned qualified lead to the next person and tell them. Does nothing when it already has an owner. */
export async function assignLead(dataId: string, contactId: string, pool: ReadonlyArray<string>, now = new Date()): Promise<string | null> {
  const lead = await queryOne<{ owner_user_id: string | null }>(`SELECT owner_user_id FROM lead_scores WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
  if (!lead || lead.owner_user_id) return lead?.owner_user_id ?? null;
  const owner = await takeTurn(dataId, await availableMembers(dataId, pool, now));
  if (!owner) return null;
  return (await setLeadOwner(dataId, contactId, owner, { onlyIfUnowned: true })) ? owner : null;
}

export async function setLeadOwner(dataId: string, contactId: string, owner: string | null, opts: { onlyIfUnowned?: boolean; actorId?: string | null } = {}): Promise<boolean> {
  const row = await withRetry(() =>
    queryOne<{ id: string }>(
      `UPDATE lead_scores SET owner_user_id = $3, assigned_at = CASE WHEN $3::text IS NULL THEN NULL ELSE NOW() END WHERE user_id = $1 AND contact_id = $2${opts.onlyIfUnowned ? " AND owner_user_id IS NULL" : ""} RETURNING id`,
      [dataId, contactId, owner]
    )
  );
  if (!row) return false;
  if (owner) {
    await query(`UPDATE sales_deals SET owner_user_id = $3, updated_at = NOW(), version = version + 1 WHERE user_id = $1 AND contact_id = $2 AND status = 'open' AND owner_user_id IS NULL AND deleted_at IS NULL`, [dataId, contactId, owner]);
    const contact = await queryOne<{ full_name: string }>(`SELECT full_name FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, contactId]);
    await enqueueNotification(dataId, { channel: "in_app", recipient: dataId, subject: "New lead for you", body: `${contact?.full_name ?? "A lead"} was assigned to you.`, data: { kind: "lead_assigned", category: "team", member_user_id: owner, contact_id: contactId, url: "/sales?tab=scoring" } }).catch((err: unknown) => console.error("[sales] assignment notice failed:", err));
  }
  void emitEvent(dataId, { type: "lead.assigned", entity: "contact", entityId: contactId, data: { owner_user_id: owner, actor_id: opts.actorId ?? null } });
  return true;
}

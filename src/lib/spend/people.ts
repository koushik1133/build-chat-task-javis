import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { DEFAULT_POLICY, PolicyConfigSchema, type PolicyConfig, type PolicyDTO } from "./types";
import { isLegacyScale, LEGACY_DIGITS, minorDigitsFor } from "@/lib/money/minor";
import { SpendError } from "./errors";
import { rescalePolicy } from "./pure";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";

/** Who is who for spend: the caller's staff profile, line managers, payees, and the org policy row. */

export interface StaffLite {
  id: string;
  display_name: string;
  email: string | null;
  membership_id: string | null;
  manager_id: string | null;
}

async function staffRows(sql: string, params: unknown[]): Promise<StaffLite[]> {
  if (!(await tableExists("staff_profiles"))) return [];
  return query<StaffLite>(sql.replace("{cols}", "id, display_name, email, membership_id, manager_id"), params).catch(async () =>
    // Before the manager_id column exists.
    (await query<Omit<StaffLite, "manager_id">>(sql.replace("{cols}", "id, display_name, email, membership_id"), params).catch(() => [])).map((r) => ({ ...r, manager_id: null }))
  );
}

export async function getStaffLite(dataId: string, staffId: string): Promise<StaffLite | null> {
  return (await staffRows(`SELECT {cols} FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, staffId]))[0] ?? null;
}

/** The active staff profile linked (via membership) to an app user in this org, if any. */
export async function staffForUser(dataId: string, orgId: string, userId: string): Promise<StaffLite | null> {
  const rows = await staffRows(
    `SELECT {cols} FROM staff_profiles WHERE user_id = $1 AND active = TRUE AND membership_id IN (SELECT id FROM memberships WHERE org_id = $2 AND user_id = $3 AND status = 'active') ORDER BY created_at ASC LIMIT 1`,
    [dataId, orgId, userId]
  );
  return rows[0] ?? null;
}

/** Login user ids of the claimant's line manager (staff_profiles.manager_id → membership → user). */
export async function managerUserIds(dataId: string, staffId: string | null): Promise<string[]> {
  if (!staffId) return [];
  const staff = await getStaffLite(dataId, staffId);
  if (!staff?.manager_id) return [];
  const rows = await query<{ user_id: string }>(
    `SELECT m.user_id FROM memberships m WHERE m.status = 'active' AND m.user_id IS NOT NULL
        AND m.id IN (SELECT membership_id FROM staff_profiles WHERE user_id = $1 AND id = $2 AND active = TRUE)`,
    [dataId, staff.manager_id]
  ).catch(() => []);
  return rows.map((r) => r.user_id);
}

export async function setStaffManager(dataId: string, staffId: string, managerId: string | null): Promise<void> {
  if (managerId === staffId) throw new SpendError(400, "A person cannot be their own manager.");
  const [staff, mgr] = await Promise.all([getStaffLite(dataId, staffId), managerId ? getStaffLite(dataId, managerId) : Promise.resolve(null)]);
  if (!staff) throw new SpendError(404, "Staff profile not found.");
  if (managerId && !mgr) throw new SpendError(404, "Manager staff profile not found.");
  await query(`UPDATE staff_profiles SET manager_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, staffId, managerId]);
}

/** Staff + manager list for the policy screen. */
export async function listStaffManagers(dataId: string): Promise<StaffLite[]> {
  return staffRows(`SELECT {cols} FROM staff_profiles WHERE user_id = $1 AND active = TRUE ORDER BY display_name ASC LIMIT 500`, [dataId]);
}

/** Org members who can be named as approvers (active logins). */
export async function orgApproverOptions(orgId: string): Promise<Array<{ user_id: string; role: string; label: string }>> {
  const rows = await query<{ user_id: string; role: string; invited_email: string | null }>(
    `SELECT user_id, role, invited_email FROM memberships WHERE org_id = $1 AND status = 'active' AND user_id IS NOT NULL ORDER BY created_at ASC LIMIT 200`,
    [orgId]
  ).catch(() => []);
  return rows.map((r) => ({ user_id: r.user_id, role: r.role, label: r.invited_email ?? `${r.role} · ${r.user_id.slice(0, 8)}` }));
}

/* ─────────────────────────────── policy row ─────────────────────────────── */

export async function getPolicy(dataId: string): Promise<PolicyDTO> {
  const row = await queryOne<{ id: string; name: string; config: string; updated_at: string | Date; amount_scale: number | null }>(`SELECT id, name, config, updated_at, amount_scale FROM expense_policies WHERE user_id = $1`, [dataId]).catch(() => null);
  if (!row) return { id: null, name: "Default policy", config: { ...DEFAULT_POLICY, currency: await getWorkspaceCurrency(dataId) }, updated_at: null };
  let parsed: PolicyConfig = DEFAULT_POLICY;
  try {
    const r = PolicyConfigSchema.safeParse(JSON.parse(row.config));
    if (r.success) parsed = isLegacyScale(r.data.currency, row.amount_scale) ? rescalePolicy(r.data, LEGACY_DIGITS, minorDigitsFor(r.data.currency)) : r.data;
  } catch {
    /* corrupt row → defaults */
  }
  return { id: row.id, name: row.name, config: parsed, updated_at: new Date(row.updated_at).toISOString() };
}

export async function savePolicy(dataId: string, config: PolicyConfig, actorId: string | null, name = "Default policy"): Promise<PolicyDTO> {
  const json = JSON.stringify(config);
  await query(
    `INSERT INTO expense_policies (id, user_id, name, currency, config, updated_by, amount_scale) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, currency = EXCLUDED.currency, config = EXCLUDED.config, amount_scale = EXCLUDED.amount_scale, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [randomUUID(), dataId, name.slice(0, 120), config.currency, json, actorId, minorDigitsFor(config.currency)]
  );
  return getPolicy(dataId);
}

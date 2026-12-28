import { query } from "@/lib/dsql";
import {
  ADJUSTABLE_ROLES,
  AREAS,
  DEFAULT_MATRIX,
  adjustableAreas,
  allowedLevels,
  applyOverrides,
  isArea,
  isAdjustableRole,
  levelOf,
  type AdjustableRole,
  type Area,
  type AreaPermission,
  type PermissionLevel,
} from "@/lib/auth/roles";

/**
 * Per-workspace access for the roles below admin (manager, member, viewer), stored in `role_area_overrides`
 * (org_id, role, area). A role with no rows uses the built-in defaults. Only the owner changes it, from Settings > Team.
 */

export interface RoleMatrix {
  /** What each adjustable role can do right now (defaults plus this workspace's changes). */
  effective: Record<AdjustableRole, Record<Area, AreaPermission>>;
  /** The built-in defaults, so the screen can show "changed" and offer a reset. */
  defaults: Record<AdjustableRole, Record<Area, AreaPermission>>;
}

type OverrideRow = { role: string; area: string; can_view: boolean | null; can_edit: boolean | null };

export async function loadRoleMatrix(orgId: string): Promise<RoleMatrix> {
  const rows = await query<OverrideRow>(`SELECT role, area, can_view, can_edit FROM role_area_overrides WHERE org_id = $1`, [orgId]).catch(() => [] as OverrideRow[]);
  const effective = {} as RoleMatrix["effective"];
  const defaults = {} as RoleMatrix["defaults"];
  for (const role of ADJUSTABLE_ROLES) {
    defaults[role] = { ...DEFAULT_MATRIX[role] };
    effective[role] = applyOverrides(role, rows.filter((r) => r.role === role));
  }
  return { effective, defaults };
}

export class RolePermissionError extends Error {
  constructor(public readonly status: 400 | 403, message: string) {
    super(message);
  }
}

export interface RolePermissionChange {
  role: AdjustableRole;
  area: Area;
  before: PermissionLevel;
  after: PermissionLevel;
}

/**
 * Set what one role can do in one area. Refuses the owner and admin rows, the areas that stay with admins, and
 * edit for the read-only viewer role. Setting a role back to its default removes the override row.
 */
export async function setRoleAreaLevel(orgId: string, roleIn: string, areaIn: string, level: PermissionLevel): Promise<RolePermissionChange> {
  if (!isAdjustableRole(roleIn)) throw new RolePermissionError(403, "Owner and admin access cannot be changed.");
  if (!isArea(areaIn) || !adjustableAreas().includes(areaIn)) throw new RolePermissionError(403, "That area stays with owners and admins.");
  if (!allowedLevels(roleIn, areaIn).includes(level)) throw new RolePermissionError(400, roleIn === "viewer" && level === "edit" ? "Viewers can only look, not change." : "That level is not available for this role.");

  const { effective } = await loadRoleMatrix(orgId);
  const before = levelOf(effective[roleIn][areaIn]);
  const defaultLevel = levelOf(DEFAULT_MATRIX[roleIn][areaIn]);
  if (level === defaultLevel) {
    await query(`DELETE FROM role_area_overrides WHERE org_id = $1 AND role = $2 AND area = $3`, [orgId, roleIn, areaIn]);
  } else {
    await query(
      `INSERT INTO role_area_overrides (org_id, role, area, can_view, can_edit, updated_at) VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (org_id, role, area) DO UPDATE SET can_view = EXCLUDED.can_view, can_edit = EXCLUDED.can_edit, updated_at = NOW()`,
      [orgId, roleIn, areaIn, level !== "none", level === "edit"]
    );
  }
  return { role: roleIn, area: areaIn, before, after: level };
}

/** Put a role back to the built-in defaults. Returns the areas that had been changed. */
export async function resetRole(orgId: string, roleIn: string): Promise<Area[]> {
  if (!isAdjustableRole(roleIn)) throw new RolePermissionError(403, "Owner and admin access cannot be changed.");
  const rows = await query<{ area: string }>(`SELECT area FROM role_area_overrides WHERE org_id = $1 AND role = $2`, [orgId, roleIn]);
  await query(`DELETE FROM role_area_overrides WHERE org_id = $1 AND role = $2`, [orgId, roleIn]);
  return rows.map((r) => r.area).filter((a): a is Area => (AREAS as readonly string[]).includes(a));
}

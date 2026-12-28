/**
 * Role × area permission matrix.
 *
 * Areas map to product modules; roles are ordered from most to least
 * privileged. Orgs may override individual cells via `role_area_overrides`.
 */
export const ROLES = ["owner", "admin", "manager", "member", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const AREAS = [
  "crm",
  "leads",
  "messaging",
  "production",
  "tasks",
  "social",
  "ads",
  "sites",
  "agents",
  "knowledge",
  "billing",
  "pos",
  "calendar",
  "helpdesk",
  "reports",
  /** Books and bank: the ledger, journal, profit and loss, balance sheet, bank feeds and bank lines. Staff roles get none until the owner grants it. */
  "books",
  "team",
  "settings",
] as const;
export type Area = (typeof AREAS)[number];

export interface AreaPermission {
  view: boolean;
  edit: boolean;
}

const ALL_EDIT: AreaPermission = { view: true, edit: true };
const VIEW_ONLY: AreaPermission = { view: true, edit: false };
const NONE: AreaPermission = { view: false, edit: false };

/** Default matrix. Owner/admin can do everything; others are scoped. */
export const DEFAULT_MATRIX: Record<Role, Record<Area, AreaPermission>> = {
  owner: Object.fromEntries(AREAS.map((a) => [a, ALL_EDIT])) as Record<Area, AreaPermission>,
  admin: Object.fromEntries(AREAS.map((a) => [a, ALL_EDIT])) as Record<Area, AreaPermission>,
  manager: {
    crm: ALL_EDIT, leads: ALL_EDIT, messaging: ALL_EDIT, production: ALL_EDIT, tasks: ALL_EDIT,
    social: ALL_EDIT, ads: ALL_EDIT, sites: ALL_EDIT, agents: ALL_EDIT, knowledge: ALL_EDIT,
    billing: ALL_EDIT, pos: ALL_EDIT, calendar: ALL_EDIT, helpdesk: ALL_EDIT, reports: VIEW_ONLY, books: ALL_EDIT,
    team: VIEW_ONLY, settings: NONE,
  },
  member: {
    crm: ALL_EDIT, leads: ALL_EDIT, messaging: ALL_EDIT, production: ALL_EDIT, tasks: ALL_EDIT,
    social: ALL_EDIT, ads: VIEW_ONLY, sites: VIEW_ONLY, agents: VIEW_ONLY, knowledge: ALL_EDIT,
    billing: VIEW_ONLY, pos: ALL_EDIT, calendar: ALL_EDIT, helpdesk: ALL_EDIT, reports: NONE, books: NONE,
    team: NONE, settings: NONE,
  },
  viewer: {
    crm: VIEW_ONLY, leads: VIEW_ONLY, messaging: VIEW_ONLY, production: VIEW_ONLY, tasks: VIEW_ONLY,
    social: VIEW_ONLY, ads: VIEW_ONLY, sites: VIEW_ONLY, agents: VIEW_ONLY, knowledge: VIEW_ONLY,
    billing: VIEW_ONLY, pos: VIEW_ONLY, calendar: VIEW_ONLY, helpdesk: VIEW_ONLY, reports: NONE, books: NONE,
    team: NONE, settings: NONE,
  },
};

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}
export function isArea(v: unknown): v is Area {
  return typeof v === "string" && (AREAS as readonly string[]).includes(v);
}

/** True when `actor` may assign/change `target` (never escalate above yourself). */
export function canManageRole(actor: Role, target: Role): boolean {
  if (actor === "owner") return true;
  if (actor === "admin") return target !== "owner";
  return false;
}

/* ── What the owner can change from Settings > Team ───────────────────────── */

/** Roles whose access the owner can adjust. Owner and admin always have everything. */
export const ADJUSTABLE_ROLES = ["manager", "member", "viewer"] as const;
export type AdjustableRole = (typeof ADJUSTABLE_ROLES)[number];

export function isAdjustableRole(v: unknown): v is AdjustableRole {
  return typeof v === "string" && (ADJUSTABLE_ROLES as readonly string[]).includes(v);
}

/** Running the workspace itself (people, settings, keys) stays with owners and admins whatever the matrix says. */
export const ADMIN_ONLY_AREAS: readonly Area[] = ["team", "settings"];

/** The areas the owner may grant or take away for a role. */
export function adjustableAreas(): Area[] {
  return AREAS.filter((a) => !ADMIN_ONLY_AREAS.includes(a));
}

/** Plain names and one-line meanings for the permission editor. */
export const AREA_INFO: Record<Area, { label: string; help: string }> = {
  crm: { label: "Customers", help: "Contacts, companies and deals." },
  leads: { label: "Enquiries", help: "Website enquiries and the lead inbox." },
  messaging: { label: "Messages", help: "Email, texts and chat with customers." },
  production: { label: "Production", help: "Manufacturing, jobs and work orders." },
  tasks: { label: "Tasks and projects", help: "To-dos, projects and milestones." },
  social: { label: "Social", help: "Social posts and campaigns." },
  ads: { label: "Ads", help: "Advertising campaigns." },
  sites: { label: "Website", help: "Website and shop pages." },
  agents: { label: "AI assistants", help: "Assistants, automations and approvals." },
  knowledge: { label: "Knowledge", help: "Documents, help articles and the AI chat." },
  billing: { label: "Quotes, invoices and stock", help: "Quotes, invoices, payments, products, orders and suppliers." },
  pos: { label: "Till", help: "Taking sales at the till and end-of-day." },
  calendar: { label: "Calendar and bookings", help: "Appointments, classes and availability." },
  helpdesk: { label: "Support", help: "Support tickets." },
  reports: { label: "Reports", help: "Business reports, dashboards and forecasts." },
  books: { label: "Books and bank", help: "Profit and loss, balance sheet, the ledger, bank feeds and bank lines. Sensitive: off for staff unless you turn it on." },
  team: { label: "Team", help: "Inviting people and changing roles. Owners and admins only." },
  settings: { label: "Settings", help: "Workspace settings, keys and billing. Owners and admins only." },
};

export type PermissionLevel = "none" | "view" | "edit";

export function levelOf(p: AreaPermission): PermissionLevel {
  return p.view ? (p.edit ? "edit" : "view") : "none";
}

export function permissionOf(level: PermissionLevel): AreaPermission {
  return level === "edit" ? ALL_EDIT : level === "view" ? VIEW_ONLY : NONE;
}

/** The levels a role may be given for an area: a viewer is read-only by definition, and some areas are never delegated. */
export function allowedLevels(role: Role, area: Area): PermissionLevel[] {
  if (role === "owner" || role === "admin") return ["edit"];
  if (ADMIN_ONLY_AREAS.includes(area)) return [levelOf(DEFAULT_MATRIX[role][area])];
  return role === "viewer" ? ["none", "view"] : ["none", "view", "edit"];
}

/**
 * Apply stored overrides to a role's default row. Mirrors scope.ts: a cell that says can_view false hides the area,
 * and edit only counts with view. Cells outside what the owner may change (see allowedLevels) are ignored.
 */
export function applyOverrides(
  role: Role,
  overrides: ReadonlyArray<{ area: string; can_view: boolean | null; can_edit: boolean | null }>
): Record<Area, AreaPermission> {
  const out: Record<Area, AreaPermission> = { ...DEFAULT_MATRIX[role] };
  if (role === "owner") return out;
  for (const o of overrides) {
    if (!isArea(o.area)) continue;
    const view = o.can_view !== false;
    const level = levelOf({ view, edit: view && o.can_edit === true });
    if (role === "admin" || !allowedLevels(role, o.area).includes(level)) continue;
    out[o.area] = permissionOf(level);
  }
  return out;
}

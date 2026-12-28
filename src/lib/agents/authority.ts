import { query, queryOne } from "@/lib/dsql";
import { AREAS, isRole, type Area, type AreaPermission, type Role } from "@/lib/auth/roles";
import { emptyPermissions, principalFromApiScopes } from "./principal";

/**
 * Whose access an agent or automation run uses.
 *
 * A run has no signed-in person behind it, so it answers to the people who made it: whoever wrote or last edited the
 * agent, automation, trigger, swarm or eval, and whoever started the run by hand. It may only do what EVERY one of them
 * may do right now, on top of the permissions the run already carries. Someone who has left, or lost an area, takes it
 * away from what they wrote until a person who has it saves it again.
 *
 * Authors are stored as comma-joined ids: a user id, `api_key:<id>`, `system` (content written by this code, which
 * only owners and admins can set up) or `legacy` (a row from before authors were recorded).
 */

export type Can = (area: Area, edit?: boolean) => boolean;

export const SYSTEM_AUTHOR = "system";
export const LEGACY_AUTHOR = "legacy";
const API_KEY_PREFIX = "api_key:";

export const apiKeyAuthor = (keyId: string): string => `${API_KEY_PREFIX}${keyId}`;

export function parseAuthors(raw: string | null | undefined): string[] {
  return raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

export function mergeAuthors(...lists: ReadonlyArray<ReadonlyArray<string> | null | undefined>): string[] {
  return [...new Set(lists.flatMap((l) => l ?? []).filter(Boolean))];
}

export function joinAuthors(list: ReadonlyArray<string> | null | undefined): string | null {
  return mergeAuthors(list).join(",") || null;
}

export interface Authored {
  created_by?: string | null;
  edited_by?: string | null;
}

/** Who a stored agent or automation answers to: its last editor, else its creator, else nobody on record. */
export function authorsOf(row: Authored | null | undefined): string[] {
  const edited = parseAuthors(row?.edited_by);
  if (edited.length) return edited;
  const created = parseAuthors(row?.created_by);
  return created.length ? created : [LEGACY_AUTHOR];
}

/** Loaded on use: the plain helpers here are imported by code (the event bus) that must not pull in the request stack. */
async function rolePermissions(orgId: string, role: Role) {
  const { effectivePermissions } = await import("@/lib/auth/scope");
  return effectivePermissions(orgId, role);
}

/** null = no restriction (owner, admin, or code-written content). */
type Matrix = Record<Area, AreaPermission> | null;

async function memberPermissions(dataId: string, userId: string): Promise<Matrix> {
  const rows =
    (await query<{ org_id: string; role: string; status: string }>(
      `SELECT m.org_id, m.role, m.status FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE o.owner_user_id = $1 AND m.user_id = $2`,
      [dataId, userId]
    )) ?? [];
  const active = rows.find((r) => r.status === "active");
  if (!active) {
    // The data id itself with no membership row at all: a workspace that has no organization yet.
    return userId === dataId && rows.length === 0 ? null : emptyPermissions();
  }
  const role: Role = isRole(active.role) ? active.role : "viewer";
  if (role === "owner" || role === "admin") return null;
  return rolePermissions(active.org_id, role);
}

/**
 * Rows from before authors were recorded. When nobody but owners and admins has ever been in the workspace, only they
 * can have made them. Otherwise a manager (who can make them by default) may have, so the row gets no more than a
 * manager has now, and no more than any other staff role that can currently edit agents.
 */
async function legacyPermissions(dataId: string): Promise<Matrix> {
  const org = await queryOne<{ id: string }>(`SELECT id FROM organizations WHERE owner_user_id = $1 LIMIT 1`, [dataId]);
  if (!org) return null;
  const staff =
    (await query<{ role: string }>(`SELECT DISTINCT role FROM memberships WHERE org_id = $1 AND user_id IS NOT NULL AND role NOT IN ('owner', 'admin')`, [org.id])) ?? [];
  if (staff.length === 0) return null;

  let out = await rolePermissions(org.id, "manager");
  for (const { role } of staff) {
    if (!isRole(role) || role === "manager") continue;
    const p = await rolePermissions(org.id, role);
    if (!p.agents.view || !p.agents.edit) continue;
    const both = emptyPermissions();
    for (const a of AREAS) both[a] = { view: out[a].view && p[a].view, edit: out[a].edit && p[a].edit };
    out = both;
  }
  return out;
}

async function apiKeyPermissions(dataId: string, keyId: string): Promise<Matrix> {
  const key = await queryOne<{ scopes: string | null }>(`SELECT scopes FROM api_keys WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [keyId, dataId]);
  if (!key) return emptyPermissions();
  let scopes: string[] = [];
  try {
    const v: unknown = JSON.parse(key.scopes ?? "[]");
    if (Array.isArray(v)) scopes = v.filter((s): s is string => typeof s === "string");
  } catch {
    /* no scopes */
  }
  return principalFromApiScopes(scopes).permissions;
}

async function authorPermissions(dataId: string, author: string): Promise<Matrix> {
  if (author === SYSTEM_AUTHOR) return null;
  if (author === LEGACY_AUTHOR) return legacyPermissions(dataId);
  if (author.startsWith(API_KEY_PREFIX)) return apiKeyPermissions(dataId, author.slice(API_KEY_PREFIX.length));
  return memberPermissions(dataId, author);
}

/**
 * The check a run must use: what `base` allows (the run's own permissions; undefined = the owner's) and every author
 * allows. Returns `base` untouched when no author restricts anything, so owner-made work behaves as before.
 * A lookup that fails throws: a run never goes ahead on a guess.
 */
export async function canForAuthors(dataId: string, authors: ReadonlyArray<string>, base?: Can): Promise<Can | undefined> {
  const limits: Array<Record<Area, AreaPermission>> = [];
  for (const author of mergeAuthors(authors)) {
    const p = await authorPermissions(dataId, author);
    if (p) limits.push(p);
  }
  if (limits.length === 0) return base;
  return (area, edit = false) => limits.every((m) => Boolean(m[area]?.view && (!edit || m[area].edit))) && (!base || base(area, edit));
}

/** Stored authors of one agent, or null when there is no such agent. */
export async function agentAuthors(dataId: string, agentId: string): Promise<string[] | null> {
  const row = await queryOne<Authored>(`SELECT * FROM agents WHERE id::text = $1 AND user_id = $2`, [agentId, dataId]);
  return row ? authorsOf(row) : null;
}

/**
 * Someone added to what an agent is told (a correction) without replacing its instructions. They join its authors, so
 * this can only narrow what the agent may do, never widen it.
 */
export async function addAgentAuthor(dataId: string, agentId: string, author: string): Promise<void> {
  const current = await agentAuthors(dataId, agentId);
  if (!current || current.includes(author)) return;
  await query(`UPDATE agents SET edited_by = $3 WHERE id::text = $1 AND user_id = $2`, [agentId, dataId, joinAuthors([...current, author])]);
}

export interface RunAuthorship {
  user_id: string;
  automation_id?: string | null;
  trigger_kind?: string | null;
  trigger_ref?: string | null;
  acting_for?: string | null;
}

const TRIGGERED = new Set(["schedule", "event", "webhook"]);

/**
 * Everyone an agent run answers to when it executes: those recorded when it was queued, plus the current authors of
 * its agent, automation and trigger (any of which may have been edited since).
 */
export async function authorsForRun(run: RunAuthorship, agent: Authored): Promise<string[]> {
  const automation = run.automation_id
    ? await queryOne<Authored>(`SELECT * FROM automations WHERE id::text = $1 AND user_id = $2`, [run.automation_id, run.user_id])
    : null;
  const trigger =
    run.trigger_ref && TRIGGERED.has(run.trigger_kind ?? "")
      ? await queryOne<{ edited_by?: string | null }>(`SELECT * FROM agent_triggers WHERE id = $1 AND user_id = $2`, [run.trigger_ref, run.user_id])
      : null;
  return mergeAuthors(parseAuthors(run.acting_for), authorsOf(agent), automation ? authorsOf(automation) : [], trigger ? authorsOf(trigger) : []);
}

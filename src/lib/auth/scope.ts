import { createHash } from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isConcurrencyConflict, query, queryOne, withRetry } from "@/lib/dsql";
import { requestMemo } from "@/lib/request-cache";
import { requireUser } from "@/lib/supabase/server";
import { isMissingTable, loadOrgPolicy, policyFromRow, type OrgPolicyRow } from "@/lib/security/session-state";
import { policyOutcome, TwoStepError, type OrgTwoStepPolicy, type TwoStepCode } from "@/lib/security/two-step-policy";
import { DEFAULT_MATRIX, applyOverrides, isRole, type Area, type AreaPermission, type Role } from "@/lib/auth/roles";

/**
 * Org-aware authorization for API routes and server components.
 *
 * Scoping model (Phase 2): each organization has an `owner_user_id`. All
 * module tables stay keyed by `user_id`; an org's data is the rows where
 * `user_id = owner_user_id`. `requireScope()` therefore returns `dataId`,
 * which routes MUST use in place of `user.id` for every data query, plus the
 * caller's role and a `can()` check.
 *
 * Usage:
 *   const scope = await requireScope({ area: "crm", edit: true });
 *   await query("SELECT … WHERE user_id = $1", [scope.dataId]);
 *
 * Errors are thrown as ScopeError; convert with `scopeErrorResponse(err)`.
 *
 * Agency mode (Phase 4, src/lib/agency/orgs.ts): a client workspace is an
 * org whose `owner_user_id` is a SYNTHETIC data id (the child org's own id),
 * not a Supabase user. It is reachable only through an active membership, so
 * the membership join below resolves it like any other org and `dataId`
 * becomes that synthetic id. `ensurePersonalOrg()` looks up
 * `owner_user_id = <auth user id>`, which can never equal a child org id, so
 * it neither adopts nor duplicates a client workspace. Archiving a client
 * suspends its memberships, which drops it out of this resolver and the switcher.
 */

export const ORG_COOKIE = "kh_org";

export class ScopeError extends Error {
  /** For code "UNAVAILABLE": the underlying infrastructure error (database down, schema not migrated). */
  public readonly underlying?: Error;
  constructor(public readonly code: "UNAUTHORIZED" | "FORBIDDEN" | "NO_ORG" | "UNAVAILABLE" | "TWO_STEP", message?: string, underlying?: Error) {
    super(message ?? code);
    this.name = "ScopeError";
    this.underlying = underlying;
  }
}

export interface OrgRow {
  id: string;
  name: string;
  slug: string;
  owner_user_id: string;
  settings: string | null;
}

export interface Scope {
  /** Authenticated Supabase user id (the actor). */
  userId: string;
  email: string | null;
  orgId: string;
  orgName: string;
  orgSlug: string;
  /** The user_id key under which this org's data lives. Use this for ALL data queries. */
  dataId: string;
  role: Role;
  isOwner: boolean;
  can(area: Area, edit?: boolean): boolean;
  /** Full effective permission matrix for the caller (for UI gating). */
  permissions: Record<Area, AreaPermission>;
}

export interface RequireScopeOptions {
  area?: Area;
  edit?: boolean;
  /** Explicit org id (e.g. from a query param) instead of the cookie. */
  orgId?: string | null;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 40) || "workspace";
}

/** Run a write that is safe to repeat, again when a simultaneous request got in its way. */
async function write(sql: string, params: unknown[]): Promise<void> {
  const run = () => query(sql, params);
  await run().catch((err) => {
    if (!isConcurrencyConflict(err)) throw err;
    return withRetry(run);
  });
}

/** The id of a person's own workspace is made from theirs, so requests arriving together can only ever make one. */
function personalOrgId(userId: string): string {
  const h = createHash("sha256").update(`personal-org:${userId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The owner's own membership, if there is none. It carries the workspace's id, so there is never a second one. */
async function ensureOwnerMembership(orgId: string, userId: string): Promise<void> {
  await write(
    `INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at)
     SELECT $1::text, $1::text, $2::text, 'owner', 'active', NOW()
      WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE org_id = $1::text AND user_id = $2::text)
     ON CONFLICT DO NOTHING`,
    [orgId, userId]
  );
}

/** The same for a workspace that already works: a failure is only logged, and the next request tries again. */
async function repairOwnerMembership(orgId: string, userId: string): Promise<void> {
  await ensureOwnerMembership(orgId, userId).catch((err) =>
    console.error("[scope] owner membership not repaired:", err instanceof Error ? err.message.slice(0, 200) : "error")
  );
}

/** Create the personal org for a user on first use. Idempotent, also for requests arriving together. */
export async function ensurePersonalOrg(userId: string, email: string | null): Promise<OrgRow> {
  const find = () => queryOne<OrgRow>(`SELECT id, name, slug, owner_user_id, settings FROM organizations WHERE owner_user_id = $1`, [userId]);
  const existing = await find();
  if (existing) {
    await repairOwnerMembership(existing.id, userId);
    return existing;
  }

  const id = personalOrgId(userId);
  const base = slugify(email?.split("@")[0] ?? "workspace");
  const name = email ? `${email.split("@")[0]}'s workspace` : "My workspace";
  let org: OrgRow | null = null;
  // The second address is for when another workspace has the short one.
  for (const slug of [`${base}-${id.slice(0, 6)}`, `${base}-${id}`]) {
    await write(
      `INSERT INTO organizations (id, name, slug, owner_user_id, settings) VALUES ($1, $2, $3, $4, NULL) ON CONFLICT DO NOTHING`,
      [id, name, slug, userId]
    );
    org = await find();
    if (org) break;
  }
  // Never carry on with a workspace that is not theirs: the next line makes them its owner.
  if (!org) throw new Error("The personal workspace could not be created.");
  await ensureOwnerMembership(org.id, userId);
  return org;
}

/** What a role may do in one workspace right now, including the owner's role changes. */
export async function effectivePermissions(orgId: string, role: Role): Promise<Record<Area, AreaPermission>> {
  if (role === "owner") return { ...DEFAULT_MATRIX.owner };
  let overrides: Array<{ area: string; can_view: boolean | null; can_edit: boolean | null }>;
  try {
    overrides = await query<{ area: string; can_view: boolean | null; can_edit: boolean | null }>(
      `SELECT area, can_view, can_edit FROM role_area_overrides WHERE org_id = $1 AND role = $2`,
      [orgId, role]
    );
  } catch (err) {
    // The owner's changes could not be read. Fall back to the standard access, but never let that hand out Books and
    // bank to a role the owner may have taken it away from (an admin always has it).
    console.error("[scope] role overrides unreadable:", err instanceof Error ? err.message.slice(0, 200) : "error");
    const safe = applyOverrides(role, []);
    if (role !== "admin") safe.books = { view: false, edit: false };
    return safe;
  }
  // Clamped on read as well as on write: a viewer never edits, and team and settings are never delegated.
  return applyOverrides(role, overrides);
}

/**
 * Effective permission matrix for the org whose data lives under `dataId`
 * (its `owner_user_id`), evaluated as the owner. Background callers with no
 * request (agent tools, cron) use this to gate reads the same way a route
 * would; an unknown data id yields the viewer matrix so nothing widens.
 */
export async function effectivePermissionsForOwner(dataId: string): Promise<Record<Area, AreaPermission>> {
  const org = await queryOne<{ id: string }>(`SELECT id FROM organizations WHERE owner_user_id = $1 LIMIT 1`, [dataId]).catch(() => null);
  if (!org) return { ...DEFAULT_MATRIX.viewer };
  return effectivePermissions(org.id, "owner");
}

/** `can(area, edit)` closure over a permission matrix. */
export function canFromPermissions(permissions: Record<Area, AreaPermission>): (area: Area, edit?: boolean) => boolean {
  return (area, edit = false) => {
    const p = permissions[area];
    return Boolean(p && p.view && (!edit || p.edit));
  };
}

/** Uncached loader for `listUserOrgs` (exported for tests). */
export async function loadUserOrgs(userId: string): Promise<Array<OrgRow & { role: Role }>> {
  const rows = await query<OrgRow & { role: string }>(
    `SELECT o.id, o.name, o.slug, o.owner_user_id, o.settings, m.role
       FROM memberships m JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = $1 AND m.status = 'active'
      ORDER BY (m.role = 'owner') DESC, o.name ASC`,
    [userId]
  );
  return rows.map((r) => ({ ...r, role: isRole(r.role) ? r.role : "viewer" }));
}

/** Orgs the user belongs to (active memberships). Per-request memoised. */
export const listUserOrgs: (userId: string) => Promise<Array<OrgRow & { role: Role }>> = requestMemo(loadUserOrgs);

/** A workspace together with its two step rule, so reading both costs one round trip. */
interface Ruled<T> {
  org: T;
  policy: OrgTwoStepPolicy;
}

function splitRule<T extends OrgPolicyRow>({ require_two_step, grace_until, accept_sso, ...org }: T): Ruled<Omit<T, keyof OrgPolicyRow>> {
  return { org, policy: policyFromRow({ require_two_step, grace_until, accept_sso }) };
}

const unavailable = (err: unknown) => new ScopeError("UNAVAILABLE", "database unavailable", err instanceof Error ? err : new Error(String(err)));

/** The rule on its own, for when it did not come with the workspace row. Unreadable stops the request. */
async function ruleFor<T extends OrgRow>(org: T): Promise<Ruled<T>> {
  try {
    return { org, policy: await loadOrgPolicy(org.owner_user_id) };
  } catch (err) {
    throw unavailable(err);
  }
}

/** The personal workspace and its rule. Created on first use. */
async function loadPersonalRuled(userId: string, email: string | null): Promise<Ruled<OrgRow>> {
  try {
    const row = await queryOne<OrgRow & OrgPolicyRow & { has_owner?: boolean }>(
      `SELECT o.id, o.name, o.slug, o.owner_user_id, o.settings, p.require_two_step, p.grace_until, p.accept_sso,
              EXISTS (SELECT 1 FROM memberships own WHERE own.org_id = o.id AND own.user_id = o.owner_user_id) AS has_owner
         FROM organizations o LEFT JOIN org_security_policies p ON p.user_id = o.owner_user_id
        WHERE o.owner_user_id = $1`,
      [userId]
    );
    if (row) {
      const { has_owner, ...rest } = row;
      // Made while an upgrade was running, before there was a table for members.
      if (has_owner === false) await repairOwnerMembership(row.id, userId);
      return splitRule(rest);
    }
  } catch (err) {
    if (!isMissingTable(err)) throw unavailable(err);
  }
  let org: OrgRow;
  try {
    org = await ensurePersonalOrg(userId, email);
  } catch (err) {
    throw unavailable(err);
  }
  return ruleFor(org);
}

/** Another workspace the person is an active member of, with its rule; null when they are not. */
async function loadMembershipRuled(userId: string, orgId: string): Promise<Ruled<OrgRow & { role: string }> | null> {
  try {
    const row = await queryOne<OrgRow & { role: string } & OrgPolicyRow>(
      `SELECT o.id, o.name, o.slug, o.owner_user_id, o.settings, m.role, p.require_two_step, p.grace_until, p.accept_sso
         FROM memberships m JOIN organizations o ON o.id = m.org_id
         LEFT JOIN org_security_policies p ON p.user_id = o.owner_user_id
        WHERE m.user_id = $1 AND m.org_id = $2 AND m.status = 'active'`,
      [userId, orgId]
    );
    return row ? splitRule(row) : null;
  } catch (err) {
    if (!isMissingTable(err)) throw unavailable(err);
  }
  // No policy table yet: read the membership alone.
  const row = await queryOne<OrgRow & { role: string }>(
    `SELECT o.id, o.name, o.slug, o.owner_user_id, o.settings, m.role
       FROM memberships m JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = $1 AND m.org_id = $2 AND m.status = 'active'`,
    [userId, orgId]
  );
  return row ? ruleFor(row) : null;
}

/**
 * Per-request memoised membership + permission lookups used by `requireScope()`.
 * Several route handlers and server components call `requireScope()` for the
 * same request (layout, page, nested data loaders); each previously re-ran the
 * personal-org SELECT, the membership JOIN and the overrides SELECT. Nothing is
 * kept after the request, so a role or rule change applies to the next one.
 */
const memoPersonalOrg = requestMemo(loadPersonalRuled);
const memoMembership = requestMemo(loadMembershipRuled);
const memoPermissions = requestMemo((orgId: string, role: Role) => effectivePermissions(orgId, role));

/**
 * Resolve the caller's scope. Throws ScopeError("UNAUTHORIZED") when not
 * signed in and ScopeError("FORBIDDEN") when the area/edit check fails.
 */
export async function requireScope(opts: RequireScopeOptions = {}): Promise<Scope> {
  let user: { id: string; email?: string | null };
  let security: Awaited<ReturnType<typeof requireUser>>["security"] | undefined;
  try {
    ({ user, security } = await requireUser());
  } catch (err) {
    // Signed in, but the second step is still owed: say so instead of a misleading 401.
    if (err instanceof TwoStepError) throw new ScopeError("TWO_STEP", err.code);
    throw new ScopeError("UNAUTHORIZED");
  }
  const email = user.email ?? null;

  // Personal org always exists so single-user flows keep working unchanged. A failure here is an
  // infrastructure fault (database unreachable, schema not migrated), not a sign-in problem, so it
  // is surfaced as UNAVAILABLE (HTTP 503 with an actionable message) instead of a misleading 401.
  const personal = await memoPersonalOrg(user.id, email);

  let wantedOrg = opts.orgId ?? null;
  if (!wantedOrg) {
    try {
      wantedOrg = (await cookies()).get(ORG_COOKIE)?.value ?? null;
    } catch {
      wantedOrg = null;
    }
  }

  let { org, policy } = personal;
  let role: Role = "owner";
  if (wantedOrg && wantedOrg !== org.id) {
    const m = await memoMembership(user.id, wantedOrg);
    if (m) {
      ({ org, policy } = m);
      role = isRole(m.org.role) ? m.org.role : "viewer";
    }
    // Unknown/foreign org id silently falls back to the personal org.
  }

  // The workspace's own two step rule. It arrived with the workspace row, and an unreadable rule stopped the request.
  if (policy.requireTwoStep) {
    const outcome = security ? policyOutcome(policy, security) : "setup_required";
    if (outcome === "challenge_required") throw new ScopeError("TWO_STEP", "two_step_required");
    if (outcome === "setup_required") throw new ScopeError("TWO_STEP", "two_step_setup_required");
  }

  const permissions = await memoPermissions(org.id, role);
  const can = (area: Area, edit = false) => {
    const p = permissions[area];
    return Boolean(p && p.view && (!edit || p.edit));
  };

  if (opts.area && !can(opts.area, opts.edit)) {
    throw new ScopeError("FORBIDDEN", `Your role (${role}) cannot ${opts.edit ? "edit" : "view"} ${opts.area}.`);
  }

  return {
    userId: user.id,
    email,
    orgId: org.id,
    orgName: org.name,
    orgSlug: org.slug,
    dataId: org.owner_user_id,
    role,
    isOwner: role === "owner",
    can,
    permissions,
  };
}

/** Map a thrown error to a JSON response, or null when it is not a scope error. */
export function scopeErrorResponse(err: unknown): NextResponse | null {
  if (err instanceof ScopeError) {
    if (err.code === "UNAVAILABLE") return infraErrorResponse(err.underlying ?? err);
    if (err.code === "UNAUTHORIZED") return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (err.code === "TWO_STEP") return twoStepResponse(new TwoStepError(err.message as TwoStepCode));
    if (err.code === "FORBIDDEN") return NextResponse.json({ error: "forbidden", detail: err.message }, { status: 403 });
    return NextResponse.json({ error: "no_organization" }, { status: 403 });
  }
  if (err instanceof TwoStepError) return twoStepResponse(err);
  if (err instanceof Error && err.message === "UNAUTHORIZED") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}

/** 403 that names the missing step and the page that fixes it. */
export function twoStepResponse(err: TwoStepError): NextResponse {
  return NextResponse.json({ error: err.code, code: err.code, detail: err.message, url: err.url }, { status: 403, headers: { "cache-control": "no-store" } });
}

/** 503 with an actionable message for database/schema faults (never leaks connection details). */
export function infraErrorResponse(err: Error): NextResponse {
  const cause = (err as { cause?: { message?: string; code?: string } }).cause;
  const text = `${err.message} ${cause?.message ?? ""}`;
  const code = (err as { code?: string }).code ?? cause?.code ?? "";
  console.error("[scope] infrastructure error:", text.slice(0, 300));
  if (code === "42P01" || code === "42703" || /relation .* does not exist|column .* does not exist/i.test(text)) {
    return NextResponse.json(
      { error: "The database schema is out of date. An administrator must run the database migrations.", code: "schema_outdated" },
      { status: 503 }
    );
  }
  if (/DSQL_ENDPOINT is not set|No database is set/i.test(text)) {
    return NextResponse.json({ error: "The database is not set up yet. Ask whoever runs this system.", code: "db_not_configured" }, { status: 503 });
  }
  return NextResponse.json({ error: "The database is temporarily unavailable. Please try again.", code: "database_unavailable" }, { status: 503 });
}

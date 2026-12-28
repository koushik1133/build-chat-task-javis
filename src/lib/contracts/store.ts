import { createHash, randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { isWorkspaceMember } from "@/lib/auth/members";
import { nextDocNumber } from "@/lib/docs/numbering";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import {
  ContractError,
  EDITABLE_STATUSES,
  addDays,
  compareDates,
  isString,
  noticeDeadline,
  normaliseTags,
  parseJsonArray,
  redlineSummary,
  termEndDate,
  todayIso,
} from "./pure";
import type { ContractCreateInput, ContractPatchInput } from "./schemas";
import {
  BILLING_KINDS,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  COUNTERPARTY_KINDS,
  VERSION_KINDS,
  type BillingKind,
  type ContractApprovalStatus,
  type ContractDTO,
  type ContractFilters,
  type ContractStatus,
  type ContractType,
  type ContractVersionDTO,
  type CounterpartyKind,
  type SavedViewDTO,
  type VersionKind,
} from "./types";
import { resolveCurrency } from "@/lib/money/workspace-currency";

export { ContractError };

/** Contract rows: CRUD, filters, versions, saved views. Every query is keyed by the org data id. */

export const CONTRACT_COLS = `id, number, title, counterparty_kind, counterparty_id, counterparty_name, counterparty_email, owner_user_id, contract_type, status,
  approval_status, approval_round, value_minor, currency, billing_kind, billing_ref_id, start_date, end_date, auto_renew, renewal_term_months,
  notice_period_days, governing_law, document_id, parent_id, quote_id, template_id, tags, notes, current_version, renewal_count, signed_at,
  activated_at, expired_at, terminated_at, termination_reason, created_by, created_at, updated_at`;

type Ts = string | Date;

export interface ContractRow {
  id: string;
  number: string;
  title: string;
  counterparty_kind: string;
  counterparty_id: string | null;
  counterparty_name: string | null;
  counterparty_email: string | null;
  owner_user_id: string | null;
  contract_type: string;
  status: string;
  approval_status: string;
  approval_round: number | string;
  value_minor: number | string;
  currency: string;
  billing_kind: string | null;
  billing_ref_id: string | null;
  start_date: Ts | null;
  end_date: Ts | null;
  auto_renew: boolean | null;
  renewal_term_months: number | string | null;
  notice_period_days: number | string | null;
  governing_law: string | null;
  document_id: string | null;
  parent_id: string | null;
  quote_id: string | null;
  template_id: string | null;
  tags: string | null;
  notes: string | null;
  current_version: number | string;
  renewal_count: number | string;
  signed_at: Ts | null;
  activated_at: Ts | null;
  expired_at: Ts | null;
  terminated_at: Ts | null;
  termination_reason: string | null;
  created_by: string | null;
  created_at: Ts;
  updated_at: Ts;
}

const iso = (v: Ts): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const isoOrNull = (v: Ts | null | undefined): string | null => (v === null || v === undefined ? null : iso(v));
/** DATE columns arrive as midnight UTC of their calendar day (src/lib/dsql.ts). */
export function dateOnly(v: Ts | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    const y = v.getUTCFullYear();
    const m = String(v.getUTCMonth() + 1).padStart(2, "0");
    const d = String(v.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}
const numOrNull = (v: number | string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

function pick<T extends string>(list: readonly T[], v: string | null | undefined, fallback: T): T {
  return v && (list as readonly string[]).includes(v) ? (v as T) : fallback;
}

export function toContractDto(r: ContractRow): ContractDTO {
  const end = dateOnly(r.end_date);
  const notice = numOrNull(r.notice_period_days);
  return {
    id: r.id,
    number: r.number,
    title: r.title,
    counterparty_kind: pick(COUNTERPARTY_KINDS, r.counterparty_kind, "customer"),
    counterparty_id: r.counterparty_id,
    counterparty_name: r.counterparty_name,
    counterparty_email: r.counterparty_email,
    owner_user_id: r.owner_user_id,
    contract_type: pick(CONTRACT_TYPES, r.contract_type, "other"),
    status: pick(CONTRACT_STATUSES, r.status, "draft"),
    approval_status: pick(["none", "pending", "approved", "rejected", "not_required"] as const, r.approval_status, "none"),
    approval_round: Number(r.approval_round ?? 0),
    value_minor: Number(r.value_minor ?? 0),
    currency: r.currency,
    billing_kind: r.billing_kind && (BILLING_KINDS as readonly string[]).includes(r.billing_kind) ? (r.billing_kind as BillingKind) : null,
    billing_ref_id: r.billing_ref_id,
    start_date: dateOnly(r.start_date),
    end_date: end,
    auto_renew: Boolean(r.auto_renew),
    renewal_term_months: numOrNull(r.renewal_term_months),
    notice_period_days: notice,
    notice_deadline: noticeDeadline(end, notice),
    governing_law: r.governing_law,
    document_id: r.document_id,
    parent_id: r.parent_id,
    quote_id: r.quote_id,
    template_id: r.template_id,
    tags: parseJsonArray(r.tags, isString),
    notes: r.notes,
    current_version: Number(r.current_version ?? 0),
    renewal_count: Number(r.renewal_count ?? 0),
    signed_at: isoOrNull(r.signed_at),
    activated_at: isoOrNull(r.activated_at),
    expired_at: isoOrNull(r.expired_at),
    terminated_at: isoOrNull(r.terminated_at),
    termination_reason: r.termination_reason,
    created_by: r.created_by,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

/* ─── reads ─────────────────────────────────────────────────────────────── */

export async function getContract(dataId: string, id: string): Promise<ContractDTO | null> {
  const row = await queryOne<ContractRow>(`SELECT ${CONTRACT_COLS} FROM contracts WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toContractDto(row) : null;
}

export async function requireContract(dataId: string, id: string): Promise<ContractDTO> {
  const c = await getContract(dataId, id);
  if (!c) throw new ContractError("Contract not found", 404, "not_found");
  return c;
}

export interface ListContractsOptions extends ContractFilters {
  cursor?: Cursor | null;
  limit?: number;
  counterparty_id?: string | null;
  statuses?: readonly ContractStatus[] | null;
  now?: Date;
}

export async function listContracts(dataId: string, opts: ListContractsOptions = {}): Promise<ContractDTO[]> {
  const params: unknown[] = [dataId];
  let where = `user_id = $1`;
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where += ` AND ${sql.replace("?", `$${params.length}`)}`;
  };
  if (opts.status) add(`status = ?`, opts.status);
  if (opts.statuses?.length) add(`status = ANY(?::text[])`, [...opts.statuses]);
  if (opts.type) add(`contract_type = ?`, opts.type);
  if (opts.counterparty_kind) add(`counterparty_kind = ?`, opts.counterparty_kind);
  if (opts.counterparty_id) add(`counterparty_id = ?`, opts.counterparty_id);
  if (opts.owner) add(`owner_user_id = ?`, opts.owner);
  if (opts.tag) add(`tags LIKE ?`, `%${JSON.stringify(opts.tag.trim().toLowerCase()).replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  if (opts.q?.trim()) {
    params.push(`%${opts.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where += ` AND (title ILIKE $${params.length} OR number ILIKE $${params.length} OR counterparty_name ILIKE $${params.length})`;
  }
  if (opts.ending_within_days !== null && opts.ending_within_days !== undefined) {
    const today = todayIso(opts.now);
    add(`end_date >= ?::date`, today);
    add(`end_date <= ?::date`, addDays(today, opts.ending_within_days));
  }
  where += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  const rows = await query<ContractRow>(`SELECT ${CONTRACT_COLS} FROM contracts WHERE ${where} ORDER BY ${keysetOrder()} LIMIT $${params.length}`, params);
  return rows.map(toContractDto);
}

/** Contracts with an end date (or notice deadline) inside the next `days`, soonest first. */
export async function upcomingRenewals(dataId: string, days = 90, now: Date = new Date(), limit = 200): Promise<Array<ContractDTO & { days_to_end: number; days_to_notice: number | null }>> {
  const today = todayIso(now);
  const horizon = addDays(today, Math.min(Math.max(days, 1), 730));
  const rows = await query<ContractRow>(
    `SELECT ${CONTRACT_COLS} FROM contracts
      WHERE user_id = $1 AND status = ANY($2::text[]) AND end_date IS NOT NULL AND end_date >= $3::date AND end_date <= $4::date
      ORDER BY end_date ASC, id ASC LIMIT $5`,
    [dataId, ["signed", "active", "renewed"], today, horizon, Math.min(Math.max(limit, 1), 500)]
  );
  return rows.map(toContractDto).map((c) => {
    const dEnd = c.end_date ? Math.round((Date.parse(`${c.end_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : 0;
    const dNotice = c.notice_deadline ? Math.round((Date.parse(`${c.notice_deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null;
    return { ...c, days_to_end: dEnd, days_to_notice: dNotice };
  });
}

/* ─── counterparty / owner resolution ──────────────────────────────────── */

export async function resolveCounterparty(dataId: string, kind: CounterpartyKind, id: string): Promise<{ name: string; email: string | null }> {
  if (kind === "supplier") {
    const s = await queryOne<{ name: string; email: string | null }>(`SELECT name, email FROM suppliers WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`, [dataId, id]);
    if (!s) throw new ContractError("Supplier not found", 404, "not_found");
    return s;
  }
  if (kind === "employee") {
    const s = await queryOne<{ display_name: string; email: string | null }>(`SELECT display_name, email FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, id]);
    if (!s) throw new ContractError("Staff member not found", 404, "not_found");
    return { name: s.display_name, email: s.email };
  }
  const c = await queryOne<{ full_name: string | null; company: string | null; email: string | null }>(`SELECT full_name, company, email FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!c) throw new ContractError("Contact not found", 404, "not_found");
  return { name: c.full_name || c.company || "Contact", email: c.email };
}

async function assertOwner(dataId: string, ownerId: string | null | undefined): Promise<void> {
  if (!ownerId) return;
  if (!(await isWorkspaceMember(dataId, ownerId))) throw new ContractError("owner_user_id is not a member of this workspace");
}

async function assertParent(dataId: string, parentId: string | null | undefined, selfId?: string): Promise<void> {
  if (!parentId) return;
  if (parentId === selfId) throw new ContractError("A contract cannot be its own parent");
  const p = await queryOne<{ id: string; parent_id: string | null }>(`SELECT id, parent_id FROM contracts WHERE user_id = $1 AND id = $2`, [dataId, parentId]);
  if (!p) throw new ContractError("Parent contract not found", 404, "not_found");
  if (selfId && p.parent_id === selfId) throw new ContractError("Parent would create a cycle");
}

/** Workspace members a contract can be owned by / routed to (owner first). */
export async function listWorkspaceMembers(dataId: string): Promise<Array<{ user_id: string; email: string | null; role: string }>> {
  const rows = await query<{ user_id: string; invited_email: string | null; role: string }>(
    `SELECT m.user_id, m.invited_email, m.role FROM memberships m JOIN organizations o ON o.id = m.org_id
      WHERE o.owner_user_id = $1 AND m.status = 'active' AND m.user_id IS NOT NULL ORDER BY m.created_at ASC LIMIT 500`,
    [dataId]
  ).catch(() => []);
  const out = rows.map((r) => ({ user_id: r.user_id, email: r.invited_email, role: r.role }));
  if (!out.some((m) => m.user_id === dataId)) out.unshift({ user_id: dataId, email: null, role: "owner" });
  return out;
}

export async function memberEmail(dataId: string, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const m = await queryOne<{ invited_email: string | null }>(
    `SELECT m.invited_email FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE o.owner_user_id = $1 AND m.user_id = $2 AND m.status = 'active' LIMIT 1`,
    [dataId, userId]
  ).catch(() => null);
  return m?.invited_email ?? null;
}

/* ─── writes ────────────────────────────────────────────────────────────── */

export interface CreateContractExtras {
  template_id?: string | null;
  document_id?: string | null;
}

export async function createContract(dataId: string, input: ContractCreateInput, actorId: string | null, extras: CreateContractExtras = {}): Promise<ContractDTO> {
  let name = input.counterparty_name?.trim() || null;
  let email = input.counterparty_email?.trim() || null;
  if (input.counterparty_id) {
    const cp = await resolveCounterparty(dataId, input.counterparty_kind, input.counterparty_id);
    name = name ?? cp.name;
    email = email ?? cp.email;
  }
  if (!name) throw new ContractError("counterparty_name is required when no counterparty_id is given");
  await assertOwner(dataId, input.owner_user_id);
  await assertParent(dataId, input.parent_id);
  let end = input.end_date ?? null;
  if (!end && input.start_date && input.term_months) end = termEndDate(input.start_date, input.term_months);
  if (input.start_date && end && compareDates(end, input.start_date) < 0) throw new ContractError("end_date must be on or after start_date");
  const id = randomUUID();
  const number = await nextDocNumber(dataId, "contract");
  const currency = await resolveCurrency(dataId, input.currency);
  await query(
    `INSERT INTO contracts (id, user_id, number, title, counterparty_kind, counterparty_id, counterparty_name, counterparty_email, owner_user_id, contract_type,
       status, approval_status, approval_round, value_minor, currency, start_date, end_date, auto_renew, renewal_term_months, notice_period_days, governing_law,
       document_id, parent_id, quote_id, template_id, tags, notes, current_version, renewal_count, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft','none',0,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,0,0,$25)`,
    [
      id, dataId, number, input.title.trim(), input.counterparty_kind, input.counterparty_id ?? null, name, email, input.owner_user_id ?? actorId ?? null,
      input.contract_type ?? "other", input.value_minor ?? 0, currency, input.start_date ?? null, end,
      input.auto_renew ?? false, input.renewal_term_months ?? null, input.notice_period_days ?? null, input.governing_law?.trim() || null,
      extras.document_id ?? null, input.parent_id ?? null, input.quote_id ?? null, extras.template_id ?? null, JSON.stringify(normaliseTags(input.tags)),
      input.notes ?? null, actorId,
    ]
  );
  void recordAudit({ dataId, userId: actorId }, { action: "contract.created", entity: "contract", entityId: id, after: { number, title: input.title, counterparty: name, type: input.contract_type ?? "other" } });
  return requireContract(dataId, id);
}

const TERM_FIELDS = ["title", "contract_type", "value_minor", "currency", "start_date", "end_date", "auto_renew", "renewal_term_months", "notice_period_days", "governing_law", "counterparty_kind", "counterparty_id", "counterparty_name", "counterparty_email", "parent_id"] as const;

/**
 * Patch metadata. Commercial terms can only change while the contract is
 * editable (draft / in review / approved); changing them on an approved or
 * in-review contract sends it back to draft so the approval chain re-runs.
 * Owner, tags and notes can change at any time.
 */
export async function updateContract(dataId: string, id: string, patch: ContractPatchInput, actorId: string | null): Promise<ContractDTO> {
  const before = await requireContract(dataId, id);
  const touchesTerms = TERM_FIELDS.some((f) => patch[f] !== undefined && JSON.stringify(patch[f]) !== JSON.stringify(before[f]));
  if (touchesTerms && !EDITABLE_STATUSES.includes(before.status)) throw new ContractError(`Terms of a ${before.status} contract are frozen; renew, amend or terminate it instead`, 409, "frozen");
  if (patch.owner_user_id !== undefined) await assertOwner(dataId, patch.owner_user_id);
  if (patch.parent_id !== undefined) await assertParent(dataId, patch.parent_id, id);
  let cpName = patch.counterparty_name;
  let cpEmail = patch.counterparty_email;
  const kind = patch.counterparty_kind ?? before.counterparty_kind;
  if (patch.counterparty_id) {
    const cp = await resolveCounterparty(dataId, kind, patch.counterparty_id);
    cpName = cpName ?? cp.name;
    cpEmail = cpEmail ?? cp.email;
  }
  const start = patch.start_date !== undefined ? patch.start_date : before.start_date;
  const end = patch.end_date !== undefined ? patch.end_date : before.end_date;
  if (start && end && compareDates(end, start) < 0) throw new ContractError("end_date must be on or after start_date");

  const sets: string[] = [];
  const values: unknown[] = [dataId, id];
  const set = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.title !== undefined) set("title", patch.title.trim());
  if (patch.counterparty_kind !== undefined) set("counterparty_kind", patch.counterparty_kind);
  if (patch.counterparty_id !== undefined) set("counterparty_id", patch.counterparty_id);
  if (cpName !== undefined) set("counterparty_name", cpName?.trim() || null);
  if (cpEmail !== undefined) set("counterparty_email", cpEmail?.trim() || null);
  if (patch.owner_user_id !== undefined) set("owner_user_id", patch.owner_user_id);
  if (patch.contract_type !== undefined) set("contract_type", patch.contract_type);
  if (patch.value_minor !== undefined) set("value_minor", patch.value_minor);
  if (patch.currency !== undefined) set("currency", patch.currency.toUpperCase());
  if (patch.start_date !== undefined) set("start_date", patch.start_date);
  if (patch.end_date !== undefined) set("end_date", patch.end_date);
  if (patch.auto_renew !== undefined) set("auto_renew", patch.auto_renew);
  if (patch.renewal_term_months !== undefined) set("renewal_term_months", patch.renewal_term_months);
  if (patch.notice_period_days !== undefined) set("notice_period_days", patch.notice_period_days);
  if (patch.governing_law !== undefined) set("governing_law", patch.governing_law?.trim() || null);
  if (patch.parent_id !== undefined) set("parent_id", patch.parent_id);
  if (patch.tags !== undefined) set("tags", JSON.stringify(normaliseTags(patch.tags)));
  if (patch.notes !== undefined) set("notes", patch.notes);
  if (sets.length === 0) return before;
  const reopen = touchesTerms && (before.status === "approved" || before.status === "in_review");
  if (reopen) sets.push(`status = 'draft'`, `approval_status = 'none'`);
  sets.push("updated_at = NOW()");
  // Conditional on the status we validated against, so a concurrent send/sign cannot be overwritten.
  values.push(before.status);
  const rows = await query<{ id: string }>(`UPDATE contracts SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 AND status = $${values.length} RETURNING id`, values);
  if (rows.length === 0) throw new ContractError("Contract changed while saving; reload and try again", 409, "conflict");
  if (reopen) await query(`UPDATE contract_approvals SET status = 'skipped' WHERE user_id = $1 AND contract_id = $2 AND status IN ('waiting','pending')`, [dataId, id]);
  void recordAudit({ dataId, userId: actorId }, { action: "contract.updated", entity: "contract", entityId: id, after: { fields: Object.keys(patch), reopened: reopen } });
  return requireContract(dataId, id);
}

/** Only drafts can be deleted; anything that reached a counterparty stays for the record. */
export async function deleteContract(dataId: string, id: string, actorId: string | null): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM contracts WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`, [dataId, id]);
  if (rows.length === 0) {
    const c = await getContract(dataId, id);
    if (c) throw new ContractError("Only draft contracts can be deleted; terminate it instead", 409, "not_draft");
    return false;
  }
  await query(`DELETE FROM contract_obligations WHERE user_id = $1 AND contract_id = $2`, [dataId, id]);
  await query(`DELETE FROM contract_approvals WHERE user_id = $1 AND contract_id = $2`, [dataId, id]);
  await query(`DELETE FROM contract_versions WHERE user_id = $1 AND contract_id = $2`, [dataId, id]);
  void recordAudit({ dataId, userId: actorId }, { action: "contract.deleted", entity: "contract", entityId: id });
  return true;
}

/**
 * Conditional status change. Returns the fresh row, or null when another
 * writer moved the contract first (callers treat that as a no-op / 409).
 */
export async function moveStatus(dataId: string, id: string, from: readonly ContractStatus[], to: ContractStatus, extra: Record<string, unknown> = {}): Promise<ContractDTO | null> {
  const values: unknown[] = [dataId, id, [...from], to];
  const sets = ["status = $4", "updated_at = NOW()"];
  for (const [col, v] of Object.entries(extra)) {
    if (!/^[a-z_]+$/.test(col)) throw new Error(`bad column ${col}`);
    if (v === SQL_NOW) {
      sets.push(`${col} = NOW()`);
      continue;
    }
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  }
  const row = await queryOne<ContractRow>(`UPDATE contracts SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 AND status = ANY($3::text[]) RETURNING ${CONTRACT_COLS}`, values);
  return row ? toContractDto(row) : null;
}

/** Sentinel for `moveStatus` extras: set the column to NOW(). */
export const SQL_NOW = Symbol("now");

export async function setApprovalStatus(dataId: string, id: string, status: ContractApprovalStatus, round?: number): Promise<void> {
  if (round !== undefined) await query(`UPDATE contracts SET approval_status = $3, approval_round = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, status, round]);
  else await query(`UPDATE contracts SET approval_status = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, status]);
}

/* ─── versions ──────────────────────────────────────────────────────────── */

interface VersionRow {
  id: string;
  version: number | string;
  change_kind: string;
  document_id: string | null;
  body_hash: string | null;
  body_md: string | null;
  redline_summary: string | null;
  start_date: Ts | null;
  end_date: Ts | null;
  value_minor: number | string | null;
  created_by: string | null;
  created_at: Ts;
}

const VERSION_COLS = `id, version, change_kind, document_id, body_hash, body_md, redline_summary, start_date, end_date, value_minor, created_by, created_at`;

function toVersionDto(r: VersionRow): ContractVersionDTO {
  return {
    id: r.id,
    version: Number(r.version),
    change_kind: pick(VERSION_KINDS, r.change_kind, "draft"),
    document_id: r.document_id,
    body_hash: r.body_hash,
    redline_summary: r.redline_summary,
    start_date: dateOnly(r.start_date),
    end_date: dateOnly(r.end_date),
    value_minor: numOrNull(r.value_minor),
    created_by: r.created_by,
    created_at: iso(r.created_at),
  };
}

export async function listVersions(dataId: string, contractId: string): Promise<ContractVersionDTO[]> {
  const rows = await query<VersionRow>(`SELECT ${VERSION_COLS} FROM contract_versions WHERE user_id = $1 AND contract_id = $2 ORDER BY version DESC LIMIT 200`, [dataId, contractId]);
  return rows.map(toVersionDto);
}

export function bodyHash(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/**
 * Append a version snapshot (document body + terms) with a redline summary
 * against the previous one. Version numbers come from a conditional bump of
 * `contracts.current_version`, retried on a lost race.
 */
export async function recordVersion(dataId: string, contract: ContractDTO, kind: VersionKind, body: string | null, actorId: string | null, terms?: { start_date: string | null; end_date: string | null; value_minor: number }): Promise<ContractVersionDTO> {
  const t = terms ?? { start_date: contract.start_date, end_date: contract.end_date, value_minor: contract.value_minor };
  return withRetry(async () => {
    const cur = await queryOne<{ current_version: number | string }>(`SELECT current_version FROM contracts WHERE user_id = $1 AND id = $2`, [dataId, contract.id]);
    if (!cur) throw new ContractError("Contract not found", 404, "not_found");
    const prevNo = Number(cur.current_version);
    const prev = prevNo > 0 ? await queryOne<VersionRow>(`SELECT ${VERSION_COLS} FROM contract_versions WHERE contract_id = $1 AND version = $2 AND user_id = $3`, [contract.id, prevNo, dataId]) : null;
    const next = prevNo + 1;
    const bumped = await query<{ id: string }>(`UPDATE contracts SET current_version = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND current_version = $4 RETURNING id`, [dataId, contract.id, next, prevNo]);
    if (bumped.length === 0) throw Object.assign(new Error("version race"), { code: "40001" });
    const text = body ?? prev?.body_md ?? "";
    const summary = redlineSummary(prev ? prev.body_md ?? "" : null, text, prev ? { start_date: dateOnly(prev.start_date), end_date: dateOnly(prev.end_date), value_minor: numOrNull(prev.value_minor) } : {}, t);
    const id = randomUUID();
    const row = await queryOne<VersionRow>(
      `INSERT INTO contract_versions (id, user_id, contract_id, version, change_kind, document_id, body_md, body_hash, redline_summary, start_date, end_date, value_minor, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${VERSION_COLS}`,
      [id, dataId, contract.id, next, kind, contract.document_id, text, text ? bodyHash(text) : null, summary, t.start_date, t.end_date, t.value_minor, actorId]
    );
    if (!row) throw new Error("version insert returned no row");
    return toVersionDto(row);
  });
}

/* ─── saved views ───────────────────────────────────────────────────────── */

export async function listSavedViews(dataId: string, memberId: string): Promise<SavedViewDTO[]> {
  const rows = await query<{ id: string; name: string; filters: string | null; created_at: Ts }>(
    `SELECT id, name, filters, created_at FROM contract_saved_views WHERE user_id = $1 AND member_user_id = $2 ORDER BY name ASC LIMIT 50`,
    [dataId, memberId]
  );
  return rows.map((r) => {
    let filters: ContractFilters = {};
    try {
      const v: unknown = JSON.parse(r.filters ?? "{}");
      if (v && typeof v === "object" && !Array.isArray(v)) filters = v as ContractFilters;
    } catch {
      /* keep empty */
    }
    return { id: r.id, name: r.name, filters, created_at: iso(r.created_at) };
  });
}

export async function createSavedView(dataId: string, memberId: string, name: string, filters: ContractFilters): Promise<SavedViewDTO> {
  const count = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM contract_saved_views WHERE user_id = $1 AND member_user_id = $2`, [dataId, memberId]);
  if (Number(count?.n ?? 0) >= 50) throw new ContractError("You can keep up to 50 saved views");
  const id = randomUUID();
  await query(`INSERT INTO contract_saved_views (id, user_id, member_user_id, name, filters) VALUES ($1,$2,$3,$4,$5)`, [id, dataId, memberId, name.trim(), JSON.stringify(filters)]);
  return { id, name: name.trim(), filters, created_at: new Date().toISOString() };
}

export async function deleteSavedView(dataId: string, memberId: string, id: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM contract_saved_views WHERE user_id = $1 AND member_user_id = $2 AND id = $3 RETURNING id`, [dataId, memberId, id]);
  return rows.length > 0;
}

export type { ContractType };

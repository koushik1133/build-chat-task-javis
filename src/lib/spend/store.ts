import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { fxFactor, listFxRates } from "@/lib/money/fx";
import { minorDigitsFor, minorWithCode, storedMinor } from "@/lib/money/minor";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { SpendError } from "./errors";
import { getPolicy, managerUserIds } from "./people";
import {
  approvalChain,
  claimTotals,
  convertAmount,
  dupKey,
  evaluateClaim,
  hasBlocking,
  isRealYmd,
  mayDecide,
  mileageAmount,
  mileageRate,
  nextStep,
  perDiemAmount,
  perDiemRate,
  type Actor,
  type ApprovalStep,
  type EngineItem,
} from "./pure";
import {
  MILEAGE_CATEGORY,
  PER_DIEM_CATEGORY,
  type ApprovalDTO,
  type ApprovalStage,
  type ClaimDTO,
  type ClaimDetail,
  type ClaimInput,
  type ClaimPatch,
  type ClaimStatus,
  type DecisionInput,
  type ItemDTO,
  type ItemInput,
  type ItemKind,
  type ItemStatus,
  type PolicyConfig,
  type ReceiptSuggestion,
  type Violation,
} from "./types";

/**
 * Claims, items and the approval workflow. Every query keys on the org data
 * id. Claim state changes are conditional UPDATE … RETURNING inside withRetry
 * so two approvers (or a double click) can never both advance the same step.
 */

/* ─────────────────────────────── rows → DTOs ─────────────────────────────── */

export interface ClaimRow {
  id: string;
  user_id: string;
  staff_id: string | null;
  claimant_user_id: string | null;
  title: string;
  period_start: string | Date | null;
  period_end: string | Date | null;
  status: ClaimStatus;
  currency: string;
  total_minor: string | number;
  approved_minor: string | number;
  reimbursable_minor: string | number;
  tax_minor: string | number;
  item_count: number;
  flag_count: number;
  approval_stage: ApprovalStage | null;
  approval_level: number;
  approver_user_ids: string | null;
  stage_entered_at: string | Date | null;
  escalated_at: string | Date | null;
  reimbursement_id: string | null;
  source: string;
  notes: string | null;
  submitted_at: string | Date | null;
  approved_at: string | Date | null;
  rejected_at: string | Date | null;
  paid_at: string | Date | null;
  posted_at: string | Date | null;
  last_reminded_at: string | Date | null;
  created_by: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  /** NULL: written as hundredths (see src/lib/money/legacy-scale.ts). */
  amount_scale?: number | null;
  staff_name?: string | null;
}

export interface ItemRow {
  id: string;
  user_id: string;
  claim_id: string;
  kind: ItemKind;
  spent_on: string | Date;
  merchant: string | null;
  category: string;
  amount_minor: string | number;
  tax_minor: string | number;
  original_amount_minor: string | number;
  original_currency: string;
  fx_rate: string | null;
  receipt_attachment_id: string | null;
  notes: string | null;
  billable: boolean;
  contact_id: string | null;
  project_id: string | null;
  paid_by: string;
  mileage_from: string | null;
  mileage_to: string | null;
  distance: string | number | null;
  distance_unit: string | null;
  vehicle: string | null;
  destination: string | null;
  days: string | number | null;
  violations: string | null;
  dup_key: string | null;
  status: ItemStatus;
  rejection_reason: string | null;
  card_txn_id: string | null;
  expense_id: string | null;
  ocr: string | null;
  created_at: string | Date;
}

const iso = (v: string | Date | null | undefined): string | null => (v === null || v === undefined ? null : new Date(v).toISOString());
export const ymd = (v: string | Date | null | undefined): string | null => (v === null || v === undefined ? null : typeof v === "string" ? v.slice(0, 10) : v.toISOString().slice(0, 10));

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function toClaimDTO(r: ClaimRow): ClaimDTO {
  return {
    id: r.id,
    staff_id: r.staff_id,
    staff_name: r.staff_name ?? null,
    claimant_user_id: r.claimant_user_id,
    title: r.title,
    period_start: ymd(r.period_start),
    period_end: ymd(r.period_end),
    status: r.status,
    currency: r.currency,
    total_minor: storedMinor(Number(r.total_minor), r.currency, r.amount_scale),
    approved_minor: storedMinor(Number(r.approved_minor), r.currency, r.amount_scale),
    reimbursable_minor: storedMinor(Number(r.reimbursable_minor), r.currency, r.amount_scale),
    tax_minor: storedMinor(Number(r.tax_minor), r.currency, r.amount_scale),
    item_count: Number(r.item_count),
    flag_count: Number(r.flag_count),
    approval_stage: r.approval_stage,
    approval_level: Number(r.approval_level),
    approver_user_ids: parseJson<string[]>(r.approver_user_ids, []),
    reimbursement_id: r.reimbursement_id,
    source: r.source,
    notes: r.notes,
    submitted_at: iso(r.submitted_at),
    approved_at: iso(r.approved_at),
    rejected_at: iso(r.rejected_at),
    paid_at: iso(r.paid_at),
    created_at: iso(r.created_at) as string,
    updated_at: iso(r.updated_at) as string,
  };
}

export function toItemDTO(r: ItemRow): ItemDTO {
  return {
    id: r.id,
    claim_id: r.claim_id,
    kind: r.kind,
    spent_on: ymd(r.spent_on) as string,
    merchant: r.merchant,
    category: r.category,
    amount_minor: Number(r.amount_minor),
    tax_minor: Number(r.tax_minor),
    original_amount_minor: Number(r.original_amount_minor),
    original_currency: r.original_currency,
    fx_rate: r.fx_rate,
    receipt_attachment_id: r.receipt_attachment_id,
    notes: r.notes,
    billable: Boolean(r.billable),
    contact_id: r.contact_id,
    project_id: r.project_id,
    paid_by: r.paid_by === "company_card" ? "company_card" : "personal",
    mileage_from: r.mileage_from,
    mileage_to: r.mileage_to,
    distance: r.distance === null ? null : Number(r.distance),
    distance_unit: r.distance_unit,
    vehicle: r.vehicle,
    destination: r.destination,
    days: r.days === null ? null : Number(r.days),
    violations: parseJson<Violation[]>(r.violations, []),
    status: r.status,
    rejection_reason: r.rejection_reason,
    card_txn_id: r.card_txn_id,
    expense_id: r.expense_id,
    ocr: parseJson<ReceiptSuggestion | null>(r.ocr, null),
    created_at: iso(r.created_at) as string,
  };
}

const CLAIM_SELECT = `SELECT c.*, s.display_name AS staff_name FROM expense_claims c LEFT JOIN staff_profiles s ON s.id = c.staff_id AND s.user_id = c.user_id`;

/* ─────────────────────────────── claims ─────────────────────────────── */

export interface ClaimOwner {
  staffId: string | null;
  claimantUserId: string | null;
  source: "app" | "crew" | "agent";
  actorId: string | null;
}

export async function getClaim(dataId: string, id: string): Promise<ClaimDTO | null> {
  let row = await queryOne<ClaimRow>(`${CLAIM_SELECT} WHERE c.user_id = $1 AND c.id = $2`, [dataId, id]);
  // A claim from before amounts used each currency's own minor units is converted, once, before anyone works on it.
  if (row && row.amount_scale === null) {
    const { convertClaim } = await import("@/lib/money/legacy-scale");
    if (await convertClaim(dataId, id)) row = await queryOne<ClaimRow>(`${CLAIM_SELECT} WHERE c.user_id = $1 AND c.id = $2`, [dataId, id]);
  }
  return row ? toClaimDTO(row) : null;
}

async function mustClaim(dataId: string, id: string): Promise<ClaimDTO> {
  const c = await getClaim(dataId, id);
  if (!c) throw new SpendError(404, "Claim not found.");
  return c;
}

export async function createClaim(dataId: string, input: ClaimInput, owner: ClaimOwner): Promise<ClaimDTO> {
  if (!owner.staffId && !owner.claimantUserId) throw new SpendError(400, "A claim needs a claimant.");
  if (input.period_start && !isRealYmd(input.period_start)) throw new SpendError(400, "period_start must be a real date.");
  if (input.period_end && !isRealYmd(input.period_end)) throw new SpendError(400, "period_end must be a real date.");
  if (input.period_start && input.period_end && input.period_end < input.period_start) throw new SpendError(400, "The period must end on or after it starts.");
  const policy = await getPolicy(dataId);
  const id = randomUUID();
  await query(
    `INSERT INTO expense_claims (id, user_id, staff_id, claimant_user_id, title, period_start, period_end, status, currency, total_minor, approved_minor, reimbursable_minor, tax_minor, item_count, flag_count, approval_level, source, notes, created_by, amount_scale)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, 0, 0, 0, 0, 0, 0, 0, $9, $10, $11, $12)`,
    [id, dataId, owner.staffId, owner.claimantUserId, input.title, input.period_start ?? null, input.period_end ?? null, (input.currency ?? policy.config.currency).toUpperCase(), owner.source, input.notes ?? null, owner.actorId, minorDigitsFor((input.currency ?? policy.config.currency).toUpperCase())]
  );
  return mustClaim(dataId, id);
}

/** The claimant's newest open draft, or a new "Expenses <Month YYYY>" draft (quick capture). */
export async function openDraftFor(dataId: string, owner: ClaimOwner, now = new Date()): Promise<ClaimDTO> {
  const params: unknown[] = [dataId];
  let who: string;
  if (owner.staffId) {
    params.push(owner.staffId);
    who = `staff_id = $2`;
  } else {
    params.push(owner.claimantUserId);
    who = `claimant_user_id = $2 AND staff_id IS NULL`;
  }
  const row = await queryOne<{ id: string }>(`SELECT id FROM expense_claims WHERE user_id = $1 AND ${who} AND status = 'draft' ORDER BY created_at DESC LIMIT 1`, params);
  if (row) return mustClaim(dataId, row.id);
  const month = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(now);
  return createClaim(dataId, { title: `Expenses ${month}` }, owner);
}

export interface ListClaimsOpts {
  status?: ClaimStatus | null;
  staffId?: string | null;
  claimantUserId?: string | null;
  /** Only submitted claims this user may decide right now (or that have no named approver when `includeOpen`). */
  approverUserId?: string | null;
  includeOpenApprovals?: boolean;
  /** "mine" matches staff OR claimant user. */
  mine?: { staffId: string | null; userId: string } | null;
  reimbursable?: boolean;
  reimbursementId?: string | null;
  limit?: number;
  cursor?: Cursor | null;
}

export async function listClaims(dataId: string, opts: ListClaimsOpts = {}): Promise<ClaimDTO[]> {
  const params: unknown[] = [dataId];
  let where = `c.user_id = $1`;
  const add = (sql: string, ...v: unknown[]) => {
    for (const x of v) params.push(x);
    where += ` AND ${sql}`;
  };
  if (opts.status) add(`c.status = $${params.length + 1}`, opts.status);
  if (opts.staffId) add(`c.staff_id = $${params.length + 1}`, opts.staffId);
  if (opts.claimantUserId) add(`c.claimant_user_id = $${params.length + 1}`, opts.claimantUserId);
  if (opts.reimbursementId) add(`c.reimbursement_id = $${params.length + 1}`, opts.reimbursementId);
  if (opts.mine) {
    if (opts.mine.staffId) add(`(c.staff_id = $${params.length + 1} OR c.claimant_user_id = $${params.length + 2})`, opts.mine.staffId, opts.mine.userId);
    else add(`c.claimant_user_id = $${params.length + 1}`, opts.mine.userId);
  }
  if (opts.approverUserId) {
    const p = params.length + 1;
    params.push(JSON.stringify(opts.approverUserId).slice(0, 200));
    where += ` AND c.status = 'submitted' AND (POSITION($${p} IN COALESCE(c.approver_user_ids, '[]')) > 0${opts.includeOpenApprovals ? ` OR COALESCE(c.approver_user_ids, '[]') = '[]'` : ""})`;
  }
  if (opts.reimbursable) where += ` AND c.status = 'approved' AND c.reimbursement_id IS NULL AND c.reimbursable_minor > 0`;
  where += keysetClause(opts.cursor, params, { alias: "c." });
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  const rows = await query<ClaimRow>(`${CLAIM_SELECT} WHERE ${where} ORDER BY ${keysetOrder("c.")} LIMIT $${params.length}`, params);
  return rows.map(toClaimDTO);
}

export async function listItems(dataId: string, claimId: string): Promise<ItemDTO[]> {
  const rows = await query<ItemRow>(`SELECT * FROM expense_claim_items WHERE user_id = $1 AND claim_id = $2 ORDER BY spent_on ASC, created_at ASC LIMIT 500`, [dataId, claimId]);
  return rows.map(toItemDTO);
}

export async function listApprovals(dataId: string, claimId: string): Promise<ApprovalDTO[]> {
  const rows = await query<{ id: string; stage: string; level: number; approver_user_id: string | null; decision: string; comment: string | null; rejected_item_ids: string | null; amount_minor: string | number; created_at: string | Date }>(
    `SELECT id, stage, level, approver_user_id, decision, comment, rejected_item_ids, amount_minor, created_at FROM expense_claim_approvals WHERE user_id = $1 AND claim_id = $2 ORDER BY created_at ASC LIMIT 200`,
    [dataId, claimId]
  );
  return rows.map((r) => ({ ...r, level: Number(r.level), rejected_item_ids: parseJson<string[]>(r.rejected_item_ids, []), amount_minor: Number(r.amount_minor), created_at: iso(r.created_at) as string }));
}

export interface Viewer extends Actor {
  staffId: string | null;
}

export function isOwnClaim(c: Pick<ClaimDTO, "staff_id" | "claimant_user_id">, v: Pick<Viewer, "userId" | "staffId">): boolean {
  return (c.claimant_user_id !== null && c.claimant_user_id === v.userId) || (c.staff_id !== null && c.staff_id === v.staffId);
}

/** View rights: the claimant, finance (billing editors), current approvers and anyone who already decided it. */
export async function canViewClaim(dataId: string, c: ClaimDTO, v: Viewer): Promise<boolean> {
  if (isOwnClaim(c, v) || v.canEditBilling || c.approver_user_ids.includes(v.userId)) return true;
  const row = await queryOne<{ ok: number }>(`SELECT 1 AS ok FROM expense_claim_approvals WHERE user_id = $1 AND claim_id = $2 AND approver_user_id = $3 LIMIT 1`, [dataId, c.id, v.userId]).catch(() => null);
  return Boolean(row);
}

export async function getClaimDetail(dataId: string, id: string, viewer: Viewer | null): Promise<ClaimDetail | null> {
  const c = await getClaim(dataId, id);
  if (!c) return null;
  if (viewer && !(await canViewClaim(dataId, c, viewer))) return null;
  const [items, approvals] = await Promise.all([listItems(dataId, id), listApprovals(dataId, id)]);
  const claimantId = c.claimant_user_id;
  const canDecide = c.status === "submitted" && viewer !== null && mayDecide(c.approver_user_ids, viewer, claimantId) && !isOwnClaim(c, viewer);
  const canEdit = c.status === "draft" && viewer !== null && (isOwnClaim(c, viewer) || viewer.canEditBilling);
  return { ...c, items, approvals, can_decide: canDecide, can_edit: canEdit };
}

export async function updateClaim(dataId: string, id: string, patch: ClaimPatch): Promise<ClaimDTO> {
  const c = await mustClaim(dataId, id);
  if (c.status !== "draft") throw new SpendError(409, "Only draft claims can be edited.");
  const sets: string[] = [];
  const params: unknown[] = [dataId, id];
  const push = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.title !== undefined) push("title", patch.title);
  if (patch.period_start !== undefined) push("period_start", patch.period_start);
  if (patch.period_end !== undefined) push("period_end", patch.period_end);
  if (patch.notes !== undefined) push("notes", patch.notes);
  if (patch.currency !== undefined && patch.currency !== c.currency) {
    if (c.item_count > 0) throw new SpendError(409, "Remove the items before changing the claim currency.");
    push("currency", patch.currency);
    push("amount_scale", minorDigitsFor(patch.currency));
  }
  if (sets.length === 0) return c;
  await query(`UPDATE expense_claims SET ${sets.join(", ")}, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'draft'`, params);
  return mustClaim(dataId, id);
}

export async function deleteClaim(dataId: string, id: string): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM expense_claims WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`, [dataId, id]);
  if (rows.length === 0) {
    if (await getClaim(dataId, id)) throw new SpendError(409, "Only draft claims can be deleted.");
    return false;
  }
  await query(`DELETE FROM expense_claim_items WHERE user_id = $1 AND claim_id = $2`, [dataId, id]);
  return true;
}

/* ─────────────────────────────── items ─────────────────────────────── */

export interface ComputedItem {
  kind: ItemKind;
  spent_on: string;
  merchant: string | null;
  category: string;
  amount_minor: number;
  tax_minor: number;
  original_amount_minor: number;
  original_currency: string;
  fx_rate: string | null;
  mileage_from: string | null;
  mileage_to: string | null;
  distance: number | null;
  distance_unit: string | null;
  vehicle: string | null;
  destination: string | null;
  days: number | null;
}

/** Pure-ish: turn validated input into stored amounts (mileage/per diem computed; FX applied). `factor` = org FX multiplier. */
export function computeItem(policy: PolicyConfig, claimCurrency: string, input: ItemInput, factor: number | null): ComputedItem {
  if (!isRealYmd(input.spent_on)) throw new SpendError(400, "spent_on must be a real date (YYYY-MM-DD).");
  const base = { spent_on: input.spent_on, mileage_from: null, mileage_to: null, distance: null, distance_unit: null, vehicle: null, destination: null, days: null };
  if (input.kind === "mileage") {
    const rate = mileageRate(policy, input.vehicle);
    if (rate === null) throw new SpendError(400, `The policy has no mileage rate for "${input.vehicle}".`);
    const distance = Math.round(input.distance * (input.round_trip ? 2 : 1) * 100) / 100;
    const amount = mileageAmount(input.distance, rate, input.round_trip);
    return { ...base, kind: "mileage", merchant: null, category: MILEAGE_CATEGORY, amount_minor: amount, tax_minor: 0, original_amount_minor: amount, original_currency: claimCurrency, fx_rate: null, mileage_from: input.mileage_from, mileage_to: input.mileage_to, distance, distance_unit: policy.mileage.unit, vehicle: input.vehicle };
  }
  if (input.kind === "per_diem") {
    const daily = perDiemRate(policy, input.destination);
    if (daily <= 0) throw new SpendError(400, `The policy has no per diem rate for "${input.destination}".`);
    const amount = perDiemAmount(daily, input.days, input.travel_days, policy.per_diem.travel_day_pct);
    return { ...base, kind: "per_diem", merchant: null, category: PER_DIEM_CATEGORY, amount_minor: amount, tax_minor: 0, original_amount_minor: amount, original_currency: claimCurrency, fx_rate: null, destination: input.destination, days: input.days };
  }
  const from = (input.currency ?? claimCurrency).toUpperCase();
  if (input.tax_minor > input.amount_minor) throw new SpendError(400, "Tax cannot exceed the amount.");
  const conv = convertAmount(input.amount_minor, from, claimCurrency, factor, input.fx_rate ?? null);
  if (!conv) throw new SpendError(400, `No exchange rate from ${from} to ${claimCurrency}. Add one under Finance → FX rates or enter the rate on the item.`);
  const taxConv = convertAmount(input.tax_minor, from, claimCurrency, factor, input.fx_rate ?? null);
  return { ...base, kind: "expense", merchant: input.merchant, category: input.category, amount_minor: conv.amount_minor, tax_minor: Math.min(taxConv?.amount_minor ?? 0, conv.amount_minor), original_amount_minor: input.amount_minor, original_currency: from, fx_rate: conv.fx_rate };
}

async function fxFor(dataId: string, from: string, to: string): Promise<number | null> {
  if (from.toUpperCase() === to.toUpperCase()) return 1;
  const rates = await listFxRates(dataId).catch(() => []);
  return fxFactor(from.toUpperCase(), to.toUpperCase(), rates);
}

/** Claim-currency amounts → policy currency (limits and approval thresholds). Without a rate the amount is compared as it is. */
async function policyConverter(dataId: string, policyCurrency: string, currencies: readonly string[]): Promise<(amountMinor: number, currency: string) => number> {
  const to = policyCurrency.toUpperCase();
  const need = [...new Set(currencies.map((c) => c.toUpperCase()))].filter((c) => c !== to);
  if (need.length === 0) return (n) => n;
  const rates = await listFxRates(dataId).catch(() => []);
  const factors = new Map(need.map((c) => [c, fxFactor(c, to, rates)]));
  return (n, c) => convertAmount(n, c, to, factors.get(c.toUpperCase()) ?? null)?.amount_minor ?? n;
}

async function assertReceipt(dataId: string, claimId: string, attachmentId: string | null | undefined): Promise<void> {
  if (!attachmentId) return;
  const row = await queryOne<{ ok: number }>(
    `SELECT 1 AS ok FROM attachments WHERE user_id = $1 AND id = $2 AND entity_kind = 'expense_claim' AND entity_id = $3 AND deleted_at IS NULL`,
    [dataId, attachmentId, claimId]
  ).catch(() => null);
  if (!row) throw new SpendError(400, "Receipt not found on this claim.");
}

async function assertLinks(dataId: string, input: ItemInput): Promise<void> {
  if (input.project_id) {
    const p = await queryOne<{ ok: number }>(`SELECT 1 AS ok FROM projects WHERE user_id = $1 AND id = $2`, [dataId, input.project_id]).catch(() => null);
    if (!p) throw new SpendError(400, "Project not found.");
  }
  if (input.contact_id) {
    const c = await queryOne<{ ok: number }>(`SELECT 1 AS ok FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, input.contact_id]).catch(() => null);
    if (!c) throw new SpendError(400, "Customer not found.");
  }
  if (input.billable && !input.project_id && !input.contact_id) throw new SpendError(400, "A billable line needs a customer or project.");
}

export async function addItem(dataId: string, claimId: string, input: ItemInput, opts: { ocr?: ReceiptSuggestion | null } = {}): Promise<ItemDTO> {
  const claim = await mustClaim(dataId, claimId);
  if (claim.status !== "draft") throw new SpendError(409, "Items can only be added to a draft claim.");
  if (claim.item_count >= 200) throw new SpendError(400, "A claim is limited to 200 items.");
  const policy = (await getPolicy(dataId)).config;
  const from = input.kind === "expense" ? (input.currency ?? claim.currency) : claim.currency;
  const factor = await fxFor(dataId, from, claim.currency);
  const c = computeItem(policy, claim.currency, input, factor);
  await Promise.all([assertReceipt(dataId, claimId, input.receipt_attachment_id), assertLinks(dataId, input)]);
  const id = randomUUID();
  await query(
    `INSERT INTO expense_claim_items (id, user_id, claim_id, kind, spent_on, merchant, category, amount_minor, tax_minor, original_amount_minor, original_currency, fx_rate,
       receipt_attachment_id, notes, billable, contact_id, project_id, paid_by, mileage_from, mileage_to, distance, distance_unit, vehicle, destination, days, violations, dup_key, status, ocr)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'personal',$18,$19,$20,$21,$22,$23,$24,'[]',$25,'pending',$26)`,
    [
      id, dataId, claimId, c.kind, c.spent_on, c.merchant, c.category, c.amount_minor, c.tax_minor, c.original_amount_minor, c.original_currency, c.fx_rate,
      input.receipt_attachment_id ?? null, input.notes ?? null, input.billable, input.contact_id ?? null, input.project_id ?? null,
      c.mileage_from, c.mileage_to, c.distance, c.distance_unit, c.vehicle, c.destination, c.days,
      dupKey(c.kind, c.merchant, c.original_amount_minor, c.original_currency, c.spent_on), opts.ocr ? JSON.stringify(opts.ocr) : null,
    ]
  );
  await refreshClaim(dataId, claimId);
  const row = await queryOne<ItemRow>(`SELECT * FROM expense_claim_items WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!row) throw new Error("item vanished after insert");
  return toItemDTO(row);
}

export async function replaceItem(dataId: string, claimId: string, itemId: string, input: ItemInput): Promise<ItemDTO> {
  const claim = await mustClaim(dataId, claimId);
  if (claim.status !== "draft") throw new SpendError(409, "Items can only be changed on a draft claim.");
  const existing = await queryOne<ItemRow>(`SELECT * FROM expense_claim_items WHERE user_id = $1 AND claim_id = $2 AND id = $3`, [dataId, claimId, itemId]);
  if (!existing) throw new SpendError(404, "Item not found.");
  const policy = (await getPolicy(dataId)).config;
  const from = input.kind === "expense" ? (input.currency ?? claim.currency) : claim.currency;
  const c = computeItem(policy, claim.currency, input, await fxFor(dataId, from, claim.currency));
  await Promise.all([assertReceipt(dataId, claimId, input.receipt_attachment_id), assertLinks(dataId, input)]);
  await query(
    `UPDATE expense_claim_items SET kind = $4, spent_on = $5, merchant = $6, category = $7, amount_minor = $8, tax_minor = $9, original_amount_minor = $10, original_currency = $11, fx_rate = $12,
        receipt_attachment_id = $13, notes = $14, billable = $15, contact_id = $16, project_id = $17, mileage_from = $18, mileage_to = $19, distance = $20, distance_unit = $21, vehicle = $22,
        destination = $23, days = $24, dup_key = $25, updated_at = NOW()
      WHERE user_id = $1 AND claim_id = $2 AND id = $3`,
    [
      dataId, claimId, itemId, c.kind, c.spent_on, c.merchant, c.category, c.amount_minor, c.tax_minor, c.original_amount_minor, c.original_currency, c.fx_rate,
      input.receipt_attachment_id ?? null, input.notes ?? null, input.billable, input.contact_id ?? null, input.project_id ?? null,
      c.mileage_from, c.mileage_to, c.distance, c.distance_unit, c.vehicle, c.destination, c.days, dupKey(c.kind, c.merchant, c.original_amount_minor, c.original_currency, c.spent_on),
    ]
  );
  await refreshClaim(dataId, claimId);
  const row = await queryOne<ItemRow>(`SELECT * FROM expense_claim_items WHERE user_id = $1 AND id = $2`, [dataId, itemId]);
  return toItemDTO(row as ItemRow);
}

export async function deleteItem(dataId: string, claimId: string, itemId: string): Promise<boolean> {
  const claim = await mustClaim(dataId, claimId);
  if (claim.status !== "draft") throw new SpendError(409, "Items can only be removed from a draft claim.");
  const rows = await query<{ id: string }>(`DELETE FROM expense_claim_items WHERE user_id = $1 AND claim_id = $2 AND id = $3 AND card_txn_id IS NULL RETURNING id`, [dataId, claimId, itemId]);
  if (rows.length === 0) return false;
  await refreshClaim(dataId, claimId);
  return true;
}

/* ─────────────────────────────── policy evaluation + totals ─────────────────────────────── */

function toEngine(i: ItemDTO): EngineItem {
  return { id: i.id, kind: i.kind, category: i.category, spent_on: i.spent_on, amount_minor: i.amount_minor, receipt_attachment_id: i.receipt_attachment_id, dup_key: dupKey(i.kind, i.merchant, i.original_amount_minor, i.original_currency, i.spent_on), status: i.status };
}

/** Policy findings for a claim's items (history = same claimant's other claims in the same months; duplicates = org-wide). */
export async function evaluateClaimItems(dataId: string, claim: ClaimDTO, items: ItemDTO[], policy?: PolicyConfig): Promise<Map<string, Violation[]>> {
  const cfg = policy ?? (await getPolicy(dataId)).config;
  const months = [...new Set(items.map((i) => i.spent_on.slice(0, 7)))];
  const keys = [...new Set(items.map((i) => toEngine(i).dup_key).filter((k): k is string => Boolean(k)))];
  const [history, dups] = await Promise.all([
    months.length && (claim.staff_id || claim.claimant_user_id)
      ? query<{ category: string; spent_on: string | Date; amount_minor: string | number; currency: string }>(
          `SELECT i.category, i.spent_on, i.amount_minor, c.currency FROM expense_claim_items i JOIN expense_claims c ON c.id = i.claim_id AND c.user_id = i.user_id
            WHERE i.user_id = $1 AND i.claim_id <> $2 AND i.status <> 'rejected' AND to_char(i.spent_on, 'YYYY-MM') = ANY($3::text[])
              AND i.claim_id IN (SELECT id FROM expense_claims WHERE user_id = $1 AND status <> 'rejected' AND ${claim.staff_id ? "staff_id = $4" : "claimant_user_id = $4"})
            LIMIT 5000`,
          [dataId, claim.id, months, claim.staff_id ?? claim.claimant_user_id]
        )
      : Promise.resolve([]),
    keys.length
      ? query<{ dup_key: string }>(
          `SELECT DISTINCT dup_key FROM expense_claim_items WHERE user_id = $1 AND dup_key = ANY($2::text[]) AND claim_id <> $3 AND status <> 'rejected'
              AND claim_id IN (SELECT id FROM expense_claims WHERE user_id = $1 AND status <> 'rejected')`,
          [dataId, keys, claim.id]
        )
      : Promise.resolve([]),
  ]);
  // Limits are set in the policy currency: compare like with like.
  const toPolicy = await policyConverter(dataId, cfg.currency, [claim.currency, ...history.map((h) => h.currency)]);
  return evaluateClaim(cfg, items.map(toEngine).map((i) => ({ ...i, amount_minor: toPolicy(i.amount_minor, claim.currency) })), {
    otherItems: history.map((h) => ({ category: h.category, spent_on: ymd(h.spent_on) as string, amount_minor: toPolicy(Number(h.amount_minor), h.currency) })),
    duplicateKeys: new Set(dups.map((d) => d.dup_key)),
  });
}

/** Re-evaluate the policy and rewrite per-item violations + claim totals. */
export async function refreshClaim(dataId: string, claimId: string): Promise<{ claim: ClaimDTO; items: ItemDTO[] }> {
  const claim = await mustClaim(dataId, claimId);
  const items = await listItems(dataId, claimId);
  const findings = await evaluateClaimItems(dataId, claim, items);
  for (const i of items) {
    const v = findings.get(i.id) ?? [];
    const json = JSON.stringify(v);
    if (json !== JSON.stringify(i.violations)) {
      await query(`UPDATE expense_claim_items SET violations = $3 WHERE user_id = $1 AND id = $2`, [dataId, i.id, json]);
      i.violations = v;
    }
  }
  const t = claimTotals(items);
  await query(
    `UPDATE expense_claims SET total_minor = $3, approved_minor = $4, reimbursable_minor = $5, tax_minor = $6, item_count = $7, flag_count = $8, updated_at = NOW() WHERE user_id = $1 AND id = $2`,
    [dataId, claimId, t.total_minor, t.approved_minor, t.reimbursable_minor, t.tax_minor, t.item_count, t.flag_count]
  );
  return { claim: await mustClaim(dataId, claimId), items };
}

/* ─────────────────────────────── workflow ─────────────────────────────── */

async function insertApproval(dataId: string, claimId: string, step: Pick<ApprovalStep, "stage" | "level">, actorId: string | null, decision: string, comment: string | null, rejected: string[], amount: number): Promise<void> {
  await query(
    `INSERT INTO expense_claim_approvals (id, user_id, claim_id, stage, level, approver_user_id, decision, comment, rejected_item_ids, amount_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [randomUUID(), dataId, claimId, step.stage, step.level, actorId, decision, comment, JSON.stringify(rejected), amount]
  );
}

async function notifyOrg(dataId: string, title: string, body: string): Promise<void> {
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, title.slice(0, 200), body.slice(0, 2000)]).catch(() => undefined);
}

export async function submitClaim(dataId: string, claimId: string, actorId: string | null): Promise<ClaimDTO> {
  const { claim, items } = await refreshClaim(dataId, claimId);
  if (claim.status !== "draft") throw new SpendError(409, "Only draft claims can be submitted.");
  if (items.length === 0) throw new SpendError(400, "Add at least one item before submitting.");
  if (hasBlocking(items.map((i) => i.violations))) {
    throw new SpendError(400, "Some items break the expense policy and must be fixed first.", { violations: items.filter((i) => i.violations.some((v) => v.severity === "block")).map((i) => ({ item_id: i.id, violations: i.violations })) });
  }
  const policy = (await getPolicy(dataId)).config;
  const toPolicy = await policyConverter(dataId, policy.currency, [claim.currency]);
  const chain = approvalChain(policy, { amount_minor: toPolicy(claim.total_minor, claim.currency), managerUserIds: await managerUserIds(dataId, claim.staff_id), claimantUserId: claim.claimant_user_id });
  const first = chain[0];
  const rows = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE expense_claims SET status = 'submitted', submitted_at = NOW(), approval_stage = $3, approval_level = $4, approver_user_ids = $5, stage_entered_at = NOW(), escalated_at = NULL, rejected_at = NULL, updated_at = NOW()
        WHERE user_id = $1 AND id = $2 AND status = 'draft' RETURNING id`,
      [dataId, claimId, first.stage, first.level, JSON.stringify(first.approvers)]
    )
  );
  if (rows.length === 0) throw new SpendError(409, "This claim was already submitted.");
  await insertApproval(dataId, claimId, first, actorId, "submitted", null, [], claim.total_minor);
  const out = await mustClaim(dataId, claimId);
  void emitEvent(dataId, { type: "claim.submitted", entity: "expense_claim", entityId: claimId, data: { title: out.title, staff_id: out.staff_id, total_minor: out.total_minor, currency: out.currency, flag_count: out.flag_count, stage: first.stage } });
  void notifyOrg(dataId, `Expense claim to approve: ${out.title}`, `${out.staff_name ?? "A team member"} submitted ${out.item_count} item${out.item_count === 1 ? "" : "s"} (${minorWithCode(out.total_minor, out.currency)})${out.flag_count ? `, ${out.flag_count} flagged by policy` : ""}.`);
  return out;
}

export interface DecideOutcome {
  claim: ClaimDTO;
  /** "advanced" = moved to the next approver; "approved" = final; "rejected" = whole claim rejected. */
  result: "advanced" | "approved" | "rejected";
  expenses_created: number;
}

/**
 * Decide the current approval step. `approve` with `rejected_items` is a
 * partial approval: those lines are rejected (with reasons), the rest go on.
 * Rejecting every line rejects the claim. The step is claimed by a conditional
 * UPDATE on (status, stage, level) so a concurrent decision gets 409.
 */
export async function decideClaim(dataId: string, claimId: string, input: DecisionInput, actor: Viewer): Promise<DecideOutcome> {
  const claim = await mustClaim(dataId, claimId);
  if (claim.status !== "submitted" || !claim.approval_stage) throw new SpendError(409, "This claim is not waiting for approval.");
  if (isOwnClaim(claim, actor)) throw new SpendError(403, "You cannot approve your own claim.");
  if (!mayDecide(claim.approver_user_ids, actor, claim.claimant_user_id)) throw new SpendError(403, "You are not an approver for this step.");
  const items = await listItems(dataId, claimId);
  const byId = new Map(items.map((i) => [i.id, i]));
  const reasons = new Map<string, string>();
  for (const r of input.rejected_items) {
    const it = byId.get(r.id);
    if (!it) throw new SpendError(400, `Item ${r.id} is not on this claim.`);
    if (it.status !== "rejected") reasons.set(r.id, r.reason);
  }
  const current = { stage: claim.approval_stage, level: claim.approval_level };
  const comment = input.comment ?? null;

  // In-memory outcome first, then one conditional UPDATE claims the step.
  const after = items.map((i) => ({ ...i, status: (input.decision === "reject" ? i.status : reasons.has(i.id) ? "rejected" : i.status) as ItemStatus }));
  const t = claimTotals(after);
  const allRejected = after.every((i) => i.status === "rejected");
  let result: DecideOutcome["result"];
  let next: ApprovalStep | null = null;
  if (input.decision === "reject" || allRejected) result = "rejected";
  else {
    const policy = (await getPolicy(dataId)).config;
    const toPolicy = await policyConverter(dataId, policy.currency, [claim.currency]);
    const chain = approvalChain(policy, { amount_minor: toPolicy(t.approved_minor, claim.currency), managerUserIds: await managerUserIds(dataId, claim.staff_id), claimantUserId: claim.claimant_user_id });
    next = nextStep(chain, current);
    result = next ? "advanced" : "approved";
  }

  // The step claim and the line decisions commit together: a crash in between must not leave a rejected line payable.
  const rejectedIds = input.decision === "reject" ? [] : [...reasons];
  let claimedStep = false;
  await withRetry(() =>
    transaction(async (client) => {
      const res =
    result === "rejected"
      ? await client.query(
          `UPDATE expense_claims SET status = 'rejected', rejected_at = NOW(), approval_stage = NULL, approver_user_ids = NULL, updated_at = NOW()
            WHERE user_id = $1 AND id = $2 AND status = 'submitted' AND approval_stage = $3 AND approval_level = $4 RETURNING id`,
          [dataId, claimId, current.stage, current.level]
        )
      : result === "advanced"
        ? await client.query(
            `UPDATE expense_claims SET approval_stage = $5, approval_level = $6, approver_user_ids = $7, stage_entered_at = NOW(), escalated_at = NULL,
                total_minor = $8, approved_minor = $9, reimbursable_minor = $10, tax_minor = $11, updated_at = NOW()
              WHERE user_id = $1 AND id = $2 AND status = 'submitted' AND approval_stage = $3 AND approval_level = $4 RETURNING id`,
            [dataId, claimId, current.stage, current.level, next?.stage, next?.level ?? 0, JSON.stringify(next?.approvers ?? []), t.total_minor, t.approved_minor, t.reimbursable_minor, t.tax_minor]
          )
        : await client.query(
            `UPDATE expense_claims SET status = 'approved', approved_at = NOW(), approval_stage = NULL, approver_user_ids = NULL,
                total_minor = $5, approved_minor = $6, reimbursable_minor = $7, tax_minor = $8, updated_at = NOW()
              WHERE user_id = $1 AND id = $2 AND status = 'submitted' AND approval_stage = $3 AND approval_level = $4 RETURNING id`,
            [dataId, claimId, current.stage, current.level, t.total_minor, t.approved_minor, t.reimbursable_minor, t.tax_minor]
          );
      claimedStep = (res.rowCount ?? 0) > 0;
      if (!claimedStep) return;
      for (const [id, reason] of rejectedIds) {
        await client.query(`UPDATE expense_claim_items SET status = 'rejected', rejection_reason = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, reason.slice(0, 500)]);
      }
      if (result === "approved") await client.query(`UPDATE expense_claim_items SET status = 'approved', updated_at = NOW() WHERE user_id = $1 AND claim_id = $2 AND status = 'pending'`, [dataId, claimId]);
    })
  );
  if (!claimedStep) throw new SpendError(409, "Someone else decided this step first. Reload the claim.");

  const decision = result === "rejected" ? "rejected" : reasons.size > 0 ? "partial" : "approved";
  await insertApproval(dataId, claimId, current, actor.userId, decision, comment, [...reasons.keys()], result === "rejected" ? 0 : t.approved_minor);

  let created = 0;
  if (result === "approved") {
    // The approval stands even if posting fails: the spend cron posts whatever is left (idempotent per line).
    created = await postClaimExpenses(dataId, claimId, actor.userId).catch((err: unknown) => {
      console.error(`[spend] posting claim ${claimId} failed:`, err);
      return 0;
    });
  }
  // Recompute flags/totals now that item statuses changed.
  const { claim: out } = await refreshClaim(dataId, claimId);
  if (result === "approved") {
    void emitEvent(dataId, { type: "claim.approved", entity: "expense_claim", entityId: claimId, data: { title: out.title, staff_id: out.staff_id, approved_minor: out.approved_minor, reimbursable_minor: out.reimbursable_minor, currency: out.currency, rejected_items: [...reasons.keys()].length } });
  }
  if (result === "rejected") void notifyOrg(dataId, `Expense claim rejected: ${out.title}`, comment ?? "The approver rejected this claim.");
  if (result === "advanced") void notifyOrg(dataId, `Expense claim needs ${next?.stage === "finance" ? "finance" : "further"} approval: ${out.title}`, `${minorWithCode(out.approved_minor, out.currency)} after ${current.stage} approval.`);
  return { claim: out, result, expenses_created: created };
}

/** Claimant takes a rejected claim back to draft (rejected lines become editable again). */
export async function reopenClaim(dataId: string, claimId: string): Promise<ClaimDTO> {
  const rows = await query<{ id: string }>(
    `UPDATE expense_claims SET status = 'draft', approval_stage = NULL, approval_level = 0, approver_user_ids = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'rejected' RETURNING id`,
    [dataId, claimId]
  );
  if (rows.length === 0) throw new SpendError(409, "Only rejected claims can be reopened.");
  await query(`UPDATE expense_claim_items SET status = 'pending', rejection_reason = NULL WHERE user_id = $1 AND claim_id = $2 AND expense_id IS NULL`, [dataId, claimId]);
  return (await refreshClaim(dataId, claimId)).claim;
}

/**
 * Approved lines → finance expenses (idempotent: lines already posted are
 * skipped). Billable lines keep their customer/project link so they show up
 * as unbilled billables on invoices; `expense.created` drives the accounting push.
 */
export async function postClaimExpenses(dataId: string, claimId: string, actorId: string | null = null): Promise<number> {
  const claim = await mustClaim(dataId, claimId);
  if (claim.status !== "approved" && claim.status !== "paid") return 0;
  const items = (await listItems(dataId, claimId)).filter((i) => i.status === "approved" && !i.expense_id);
  if (items.length === 0) return 0;
  const { createExpense } = await import("@/lib/finance/expenses");
  let created = 0;
  for (const i of items) {
    // Claim the line first so a concurrent poster cannot create a second expense.
    const marker = `posting:${randomUUID()}`;
    const claimed = await query<{ id: string }>(`UPDATE expense_claim_items SET expense_id = $3 WHERE user_id = $1 AND id = $2 AND expense_id IS NULL RETURNING id`, [dataId, i.id, marker]);
    if (claimed.length === 0) continue;
    try {
      const what = i.kind === "mileage" ? `Mileage ${i.mileage_from ?? ""} → ${i.mileage_to ?? ""} (${i.distance ?? 0} ${i.distance_unit ?? ""})` : i.kind === "per_diem" ? `Per diem ${i.destination ?? ""} × ${i.days ?? 0}` : i.notes ?? "";
      const ref = i.billable && i.project_id ? { ref_kind: "project", ref_id: i.project_id } : i.billable && i.contact_id ? { ref_kind: "contact", ref_id: i.contact_id } : { ref_kind: "expense_claim", ref_id: claimId };
      const exp = await createExpense(
        dataId,
        {
          category: i.category.slice(0, 40),
          vendor: i.merchant ?? (i.kind === "mileage" ? "Mileage" : i.kind === "per_diem" ? "Per diem" : null),
          description: `Claim “${claim.title}”${claim.staff_name ? ` · ${claim.staff_name}` : ""}${what ? ` · ${what}` : ""}${i.paid_by === "company_card" ? " · company card" : ""}`.slice(0, 2000),
          amount_minor: i.amount_minor - i.tax_minor,
          currency: claim.currency,
          tax_minor: i.tax_minor,
          spent_at: new Date(`${i.spent_on}T12:00:00Z`).toISOString(),
          receipt_url: null,
          ref_kind: ref.ref_kind,
          ref_id: ref.ref_id,
          billable: i.billable,
        },
        actorId,
        { claimItemId: i.id }
      );
      await query(`UPDATE expense_claim_items SET expense_id = $3 WHERE user_id = $1 AND id = $2 AND expense_id = $4`, [dataId, i.id, exp.id, marker]);
      created++;
    } catch (err) {
      await query(`UPDATE expense_claim_items SET expense_id = NULL WHERE user_id = $1 AND id = $2 AND expense_id = $3`, [dataId, i.id, marker]).catch(() => undefined);
      throw err;
    }
  }
  await query(`UPDATE expense_claims SET posted_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, claimId]);
  return created;
}

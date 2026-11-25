import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { isWorkspaceMember } from "@/lib/auth/members";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { ContractError, isString, parseJsonArray, selectApprovalRule } from "./pure";
import type { ApprovalRuleCreateSchema, ApprovalRulePatchSchema } from "./schemas";
import { memberEmail, moveStatus, requireContract, setApprovalStatus } from "./store";
import {
  APPROVAL_STEP_STATUSES,
  CONTRACT_TYPES,
  type ApprovalRuleDTO,
  type ApprovalStepDTO,
  type ApprovalStepStatus,
  type ContractDTO,
  type ContractType,
} from "./types";

/**
 * Internal approval chains. A contract is routed by the single best-matching
 * rule (by type / value / currency) to its approvers in sequence: step 0 is
 * `pending`, later steps `waiting`. Each approval promotes the next step; the
 * last one approves the contract (`contract.approved`). A rejection skips the
 * remaining steps and returns the contract to draft. Sending is blocked until
 * the contract is approved.
 */

type Ts = string | Date;
const iso = (v: Ts): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const isoOrNull = (v: Ts | null): string | null => (v === null ? null : iso(v));

/* ─── rules ─────────────────────────────────────────────────────────────── */

interface RuleRow {
  id: string;
  name: string;
  priority: number | string;
  contract_types: string | null;
  min_value_minor: number | string | null;
  max_value_minor: number | string | null;
  currency: string | null;
  approver_user_ids: string | null;
  active: boolean | null;
  created_at: Ts;
}
const RULE_COLS = `id, name, priority, contract_types, min_value_minor, max_value_minor, currency, approver_user_ids, active, created_at`;

const isType = (v: unknown): v is ContractType => typeof v === "string" && (CONTRACT_TYPES as readonly string[]).includes(v);

function toRule(r: RuleRow): ApprovalRuleDTO {
  return {
    id: r.id,
    name: r.name,
    priority: Number(r.priority),
    contract_types: parseJsonArray(r.contract_types, isType),
    min_value_minor: r.min_value_minor === null ? null : Number(r.min_value_minor),
    max_value_minor: r.max_value_minor === null ? null : Number(r.max_value_minor),
    currency: r.currency,
    approver_user_ids: parseJsonArray(r.approver_user_ids, isString),
    active: Boolean(r.active),
    created_at: iso(r.created_at),
  };
}

export async function listApprovalRules(dataId: string): Promise<ApprovalRuleDTO[]> {
  const rows = await query<RuleRow>(`SELECT ${RULE_COLS} FROM contract_approval_rules WHERE user_id = $1 ORDER BY priority ASC, created_at ASC LIMIT 200`, [dataId]);
  return rows.map(toRule);
}

async function assertApprovers(dataId: string, ids: string[]): Promise<void> {
  if (new Set(ids).size !== ids.length) throw new ContractError("An approver can appear only once in a chain");
  for (const id of ids) if (!(await isWorkspaceMember(dataId, id))) throw new ContractError(`Approver ${id} is not a member of this workspace`);
}

function assertRange(min: number | null | undefined, max: number | null | undefined): void {
  if (min !== null && min !== undefined && max !== null && max !== undefined && max < min) throw new ContractError("max_value_minor must be at least min_value_minor");
}

export async function createApprovalRule(dataId: string, input: z.infer<typeof ApprovalRuleCreateSchema>, actorId: string | null): Promise<ApprovalRuleDTO> {
  await assertApprovers(dataId, input.approver_user_ids);
  assertRange(input.min_value_minor, input.max_value_minor);
  const id = randomUUID();
  const row = await queryOne<RuleRow>(
    `INSERT INTO contract_approval_rules (id, user_id, name, priority, contract_types, min_value_minor, max_value_minor, currency, approver_user_ids, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${RULE_COLS}`,
    [id, dataId, input.name.trim(), input.priority ?? 100, JSON.stringify(input.contract_types ?? []), input.min_value_minor ?? null, input.max_value_minor ?? null, input.currency ?? null, JSON.stringify(input.approver_user_ids), input.active ?? true]
  );
  if (!row) throw new Error("rule insert returned no row");
  void recordAudit({ dataId, userId: actorId }, { action: "contract_rule.created", entity: "contract_approval_rule", entityId: id, after: { name: input.name, approvers: input.approver_user_ids.length } });
  return toRule(row);
}

export async function updateApprovalRule(dataId: string, id: string, patch: z.infer<typeof ApprovalRulePatchSchema>, actorId: string | null): Promise<ApprovalRuleDTO> {
  const cur = await queryOne<RuleRow>(`SELECT ${RULE_COLS} FROM contract_approval_rules WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!cur) throw new ContractError("Rule not found", 404, "not_found");
  const before = toRule(cur);
  if (patch.approver_user_ids) await assertApprovers(dataId, patch.approver_user_ids);
  assertRange(patch.min_value_minor !== undefined ? patch.min_value_minor : before.min_value_minor, patch.max_value_minor !== undefined ? patch.max_value_minor : before.max_value_minor);
  const sets: string[] = [];
  const values: unknown[] = [dataId, id];
  const set = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name.trim());
  if (patch.priority !== undefined) set("priority", patch.priority);
  if (patch.contract_types !== undefined) set("contract_types", JSON.stringify(patch.contract_types));
  if (patch.min_value_minor !== undefined) set("min_value_minor", patch.min_value_minor);
  if (patch.max_value_minor !== undefined) set("max_value_minor", patch.max_value_minor);
  if (patch.currency !== undefined) set("currency", patch.currency);
  if (patch.approver_user_ids !== undefined) set("approver_user_ids", JSON.stringify(patch.approver_user_ids));
  if (patch.active !== undefined) set("active", patch.active);
  if (sets.length === 0) return before;
  sets.push("updated_at = NOW()");
  const row = await queryOne<RuleRow>(`UPDATE contract_approval_rules SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 RETURNING ${RULE_COLS}`, values);
  if (!row) throw new ContractError("Rule not found", 404, "not_found");
  void recordAudit({ dataId, userId: actorId }, { action: "contract_rule.updated", entity: "contract_approval_rule", entityId: id, after: { fields: Object.keys(patch) } });
  return toRule(row);
}

export async function deleteApprovalRule(dataId: string, id: string, actorId: string | null): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM contract_approval_rules WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id]);
  if (rows.length) void recordAudit({ dataId, userId: actorId }, { action: "contract_rule.deleted", entity: "contract_approval_rule", entityId: id });
  return rows.length > 0;
}

/** The rule that would govern this contract right now (for previews in the UI). */
export async function ruleForContract(dataId: string, c: Pick<ContractDTO, "contract_type" | "value_minor" | "currency">): Promise<ApprovalRuleDTO | null> {
  return selectApprovalRule(await listApprovalRules(dataId), c);
}

/* ─── steps ─────────────────────────────────────────────────────────────── */

interface StepRow {
  id: string;
  contract_id: string;
  rule_id: string | null;
  round: number | string;
  step_index: number | string;
  approver_user_id: string;
  status: string;
  comment: string | null;
  decided_by: string | null;
  decided_at: Ts | null;
  created_at: Ts;
}
const STEP_COLS = `id, contract_id, rule_id, round, step_index, approver_user_id, status, comment, decided_by, decided_at, created_at`;

function toStep(r: StepRow): ApprovalStepDTO {
  return {
    id: r.id,
    contract_id: r.contract_id,
    rule_id: r.rule_id,
    round: Number(r.round),
    step_index: Number(r.step_index),
    approver_user_id: r.approver_user_id,
    status: (APPROVAL_STEP_STATUSES as readonly string[]).includes(r.status) ? (r.status as ApprovalStepStatus) : "waiting",
    comment: r.comment,
    decided_by: r.decided_by,
    decided_at: isoOrNull(r.decided_at),
    created_at: iso(r.created_at),
  };
}

export async function listApprovalSteps(dataId: string, contractId: string): Promise<ApprovalStepDTO[]> {
  const rows = await query<StepRow>(`SELECT ${STEP_COLS} FROM contract_approvals WHERE user_id = $1 AND contract_id = $2 ORDER BY round DESC, step_index ASC LIMIT 200`, [dataId, contractId]);
  return rows.map(toStep);
}

/** The caller's approval queue: pending steps assigned to them, with the contract summary. */
export async function myApprovalQueue(dataId: string, memberId: string): Promise<Array<ApprovalStepDTO & { contract: { id: string; number: string; title: string; counterparty_name: string | null; value_minor: number; currency: string; contract_type: string } }>> {
  const rows = await query<StepRow & { c_number: string; c_title: string; c_cp: string | null; c_value: number | string; c_currency: string; c_type: string }>(
    `SELECT a.id, a.contract_id, a.rule_id, a.round, a.step_index, a.approver_user_id, a.status, a.comment, a.decided_by, a.decided_at, a.created_at,
            c.number AS c_number, c.title AS c_title, c.counterparty_name AS c_cp, c.value_minor AS c_value, c.currency AS c_currency, c.contract_type AS c_type
       FROM contract_approvals a JOIN contracts c ON c.id = a.contract_id AND c.user_id = a.user_id
      WHERE a.user_id = $1 AND a.approver_user_id = $2 AND a.status = 'pending' AND c.status = 'in_review'
      ORDER BY a.created_at ASC LIMIT 100`,
    [dataId, memberId]
  );
  return rows.map((r) => ({
    ...toStep(r),
    contract: { id: r.contract_id, number: r.c_number, title: r.c_title, counterparty_name: r.c_cp, value_minor: Number(r.c_value), currency: r.c_currency, contract_type: r.c_type },
  }));
}

async function notifyApprover(dataId: string, contract: ContractDTO, approverId: string): Promise<void> {
  const subject = `Approval needed: ${contract.number} ${contract.title}`;
  const body = `${contract.title} (${contract.counterparty_name ?? "counterparty"}) is waiting for your approval.`;
  const data = { kind: "contract_approval", contract_id: contract.id, href: `/contracts?id=${contract.id}`, category: "approvals", member_user_id: approverId };
  await enqueueNotification(dataId, { channel: "in_app", recipient: approverId, subject, body, data }).catch(() => undefined);
  const email = await memberEmail(dataId, approverId);
  if (email) await enqueueNotification(dataId, { channel: "email", recipient: email, subject, body: `${body}\n\nReview it under Contracts → Approvals.`, data }).catch(() => undefined);
}

export interface SubmitResult {
  contract: ContractDTO;
  rule: ApprovalRuleDTO | null;
  steps: ApprovalStepDTO[];
  /** True when no rule matched (or the rule had no approvers) and the contract was approved immediately. */
  auto_approved: boolean;
}

/** draft → in_review (or straight to approved when no rule applies). */
export async function submitForApproval(dataId: string, contractId: string, actorId: string | null): Promise<SubmitResult> {
  const contract = await requireContract(dataId, contractId);
  if (contract.status !== "draft") throw new ContractError(`Only drafts can be submitted (this one is ${contract.status.replace("_", " ")})`, 409, "invalid_transition");
  if (!contract.document_id) throw new ContractError("Generate or attach the contract document before submitting it for approval");
  const rule = await ruleForContract(dataId, contract);
  if (!rule || rule.approver_user_ids.length === 0) {
    const moved = await moveStatus(dataId, contractId, ["draft"], "approved", { approval_status: "not_required" });
    if (!moved) throw new ContractError("Contract changed while submitting; reload and try again", 409, "conflict");
    void recordAudit({ dataId, userId: actorId }, { action: "contract.approved", entity: "contract", entityId: contractId, after: { auto: true } });
    void emitEvent(dataId, { type: "contract.approved", entity: "contract", entityId: contractId, data: { number: moved.number, title: moved.title, auto: true, value_minor: moved.value_minor, currency: moved.currency } });
    return { contract: moved, rule, steps: [], auto_approved: true };
  }
  const round = contract.approval_round + 1;
  const moved = await moveStatus(dataId, contractId, ["draft"], "in_review", { approval_status: "pending", approval_round: round });
  if (!moved) throw new ContractError("Contract changed while submitting; reload and try again", 409, "conflict");
  for (let i = 0; i < rule.approver_user_ids.length; i++) {
    await query(
      `INSERT INTO contract_approvals (id, user_id, contract_id, rule_id, round, step_index, approver_user_id, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), dataId, contractId, rule.id, round, i, rule.approver_user_ids[i], i === 0 ? "pending" : "waiting"]
    );
  }
  await notifyApprover(dataId, moved, rule.approver_user_ids[0]);
  void recordAudit({ dataId, userId: actorId }, { action: "contract.submitted", entity: "contract", entityId: contractId, after: { rule: rule.name, approvers: rule.approver_user_ids, round } });
  return { contract: moved, rule, steps: (await listApprovalSteps(dataId, contractId)).filter((s) => s.round === round), auto_approved: false };
}

export interface DecideContractInput {
  decision: "approved" | "rejected";
  comment?: string | null;
}

/**
 * Decide the current pending step. Only that step's approver may decide; the
 * workspace owner may override (recorded as such). The pending → decided flip
 * is a conditional UPDATE, so two clicks cannot both advance the chain.
 */
export async function decideApproval(dataId: string, contractId: string, actor: { userId: string; role: string }, input: DecideContractInput): Promise<{ contract: ContractDTO; step: ApprovalStepDTO; completed: boolean }> {
  const contract = await requireContract(dataId, contractId);
  if (contract.status !== "in_review") throw new ContractError("This contract is not waiting for approval", 409, "not_in_review");
  const pending = await queryOne<StepRow>(
    `SELECT ${STEP_COLS} FROM contract_approvals WHERE user_id = $1 AND contract_id = $2 AND round = $3 AND status = 'pending' ORDER BY step_index ASC LIMIT 1`,
    [dataId, contractId, contract.approval_round]
  );
  if (!pending) throw new ContractError("No approval step is pending", 409, "no_pending_step");
  const override = pending.approver_user_id !== actor.userId;
  if (override && actor.role !== "owner") throw new ContractError("Only the assigned approver can decide this step", 403, "forbidden");
  if (input.decision === "rejected" && !input.comment?.trim()) throw new ContractError("Add a comment explaining the rejection", 422, "comment_required");
  const comment = [override ? "[owner override]" : "", input.comment?.trim() ?? ""].filter(Boolean).join(" ") || null;
  const decided = await queryOne<StepRow>(
    `UPDATE contract_approvals SET status = $4, comment = $5, decided_by = $6, decided_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'pending' AND contract_id = $3 RETURNING ${STEP_COLS}`,
    [dataId, pending.id, contractId, input.decision, comment, actor.userId]
  );
  if (!decided) throw new ContractError("This step was already decided", 409, "already_decided");
  const step = toStep(decided);

  if (input.decision === "rejected") {
    await query(`UPDATE contract_approvals SET status = 'skipped' WHERE user_id = $1 AND contract_id = $2 AND round = $3 AND status = 'waiting'`, [dataId, contractId, contract.approval_round]);
    const moved = await moveStatus(dataId, contractId, ["in_review"], "draft", { approval_status: "rejected" });
    void recordAudit({ dataId, userId: actor.userId }, { action: "contract.rejected", entity: "contract", entityId: contractId, after: { step: step.step_index, comment } });
    if (contract.owner_user_id) {
      await enqueueNotification(dataId, {
        channel: "in_app",
        recipient: contract.owner_user_id,
        subject: `${contract.number} was sent back`,
        body: `Approval rejected: ${comment ?? ""}`.trim(),
        data: { kind: "contract_rejected", contract_id: contractId, href: `/contracts?id=${contractId}`, category: "approvals", member_user_id: contract.owner_user_id },
      }).catch(() => undefined);
    }
    return { contract: moved ?? (await requireContract(dataId, contractId)), step, completed: false };
  }

  const next = await queryOne<StepRow>(
    `UPDATE contract_approvals SET status = 'pending' WHERE user_id = $1 AND contract_id = $2 AND round = $3 AND step_index = $4 AND status = 'waiting' RETURNING ${STEP_COLS}`,
    [dataId, contractId, contract.approval_round, step.step_index + 1]
  );
  void recordAudit({ dataId, userId: actor.userId }, { action: "contract.approval_step", entity: "contract", entityId: contractId, after: { step: step.step_index, decision: "approved", override } });
  if (next) {
    await notifyApprover(dataId, contract, next.approver_user_id);
    return { contract: await requireContract(dataId, contractId), step, completed: false };
  }
  const moved = await moveStatus(dataId, contractId, ["in_review"], "approved", { approval_status: "approved" });
  if (!moved) return { contract: await requireContract(dataId, contractId), step, completed: false };
  void emitEvent(dataId, { type: "contract.approved", entity: "contract", entityId: contractId, data: { number: moved.number, title: moved.title, auto: false, round: contract.approval_round, value_minor: moved.value_minor, currency: moved.currency } });
  void recordAudit({ dataId, userId: actor.userId }, { action: "contract.approved", entity: "contract", entityId: contractId, after: { round: contract.approval_round } });
  return { contract: moved, step, completed: true };
}

/** approved/in_review → draft (e.g. to edit after approval). Open steps are skipped. */
export async function reopenContract(dataId: string, contractId: string, actorId: string | null): Promise<ContractDTO> {
  const moved = await moveStatus(dataId, contractId, ["approved", "in_review"], "draft", { approval_status: "none" });
  if (!moved) throw new ContractError("Only approved or in-review contracts can be reopened", 409, "invalid_transition");
  await query(`UPDATE contract_approvals SET status = 'skipped' WHERE user_id = $1 AND contract_id = $2 AND status IN ('waiting','pending')`, [dataId, contractId]);
  await setApprovalStatus(dataId, contractId, "none");
  void recordAudit({ dataId, userId: actorId }, { action: "contract.reopened", entity: "contract", entityId: contractId });
  return moved;
}

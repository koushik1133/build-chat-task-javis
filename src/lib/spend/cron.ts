import { randomUUID } from "crypto";
import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { getPolicy } from "./people";
import { timeoutFallback } from "./pure";
import type { ApprovalStage, PolicyConfig } from "./types";

/**
 * Spend cron (hourly is plenty): remind claimants about stale drafts and move
 * approvals nobody decided in time to the fallback approver group. Both are
 * bounded per tick and idempotent (last_reminded_at / escalated_at).
 */

const DAY = 86_400_000;

async function policyCache(): Promise<(dataId: string) => Promise<PolicyConfig>> {
  const cache = new Map<string, PolicyConfig>();
  return async (dataId) => {
    const hit = cache.get(dataId);
    if (hit) return hit;
    const p = (await getPolicy(dataId)).config;
    cache.set(dataId, p);
    return p;
  };
}

async function notify(dataId: string, title: string, body: string): Promise<void> {
  await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, title.slice(0, 200), body.slice(0, 2000)]).catch(() => undefined);
}

/** Drafts with items, untouched for the policy's `draft_reminder_days`, reminded at most once per that window. */
export async function remindStaleDrafts(now = new Date(), limit = 200): Promise<{ scanned: number; reminded: number }> {
  if (!(await tableExists("expense_claims"))) return { scanned: 0, reminded: 0 };
  const rows = await query<{ id: string; user_id: string; title: string; item_count: number; updated_at: string | Date; last_reminded_at: string | Date | null }>(
    `SELECT id, user_id, title, item_count, updated_at, last_reminded_at FROM expense_claims
      WHERE status = 'draft' AND item_count > 0 AND updated_at < $1 AND (last_reminded_at IS NULL OR last_reminded_at < $1)
      ORDER BY updated_at ASC LIMIT $2`,
    [new Date(now.getTime() - DAY).toISOString(), Math.min(Math.max(limit, 1), 1000)]
  );
  const policy = await policyCache();
  let reminded = 0;
  for (const r of rows) {
    const days = (await policy(r.user_id)).draft_reminder_days;
    const cutoff = now.getTime() - days * DAY;
    if (new Date(r.updated_at).getTime() > cutoff) continue;
    if (r.last_reminded_at && new Date(r.last_reminded_at).getTime() > cutoff) continue;
    const upd = await query<{ id: string }>(
      `UPDATE expense_claims SET last_reminded_at = $3 WHERE user_id = $1 AND id = $2 AND status = 'draft' AND (last_reminded_at IS NULL OR last_reminded_at < $4) RETURNING id`,
      [r.user_id, r.id, now.toISOString(), new Date(cutoff).toISOString()]
    );
    if (upd.length === 0) continue;
    await notify(r.user_id, `Unsubmitted expense claim: ${r.title}`, `${r.item_count} item${r.item_count === 1 ? "" : "s"} waiting in a draft for more than ${days} days. Submit it so it can be approved and reimbursed.`);
    reminded++;
  }
  return { scanned: rows.length, reminded };
}

/** Approvals pending longer than `escalate_after_days` move once to the fallback group (configured approvers → first escalation group → billing editors). */
export async function escalateStaleApprovals(now = new Date(), limit = 200): Promise<{ scanned: number; escalated: number }> {
  if (!(await tableExists("expense_claims"))) return { scanned: 0, escalated: 0 };
  const rows = await query<{ id: string; user_id: string; title: string; claimant_user_id: string | null; approval_stage: ApprovalStage; approval_level: number; approver_user_ids: string | null; stage_entered_at: string | Date | null }>(
    `SELECT id, user_id, title, claimant_user_id, approval_stage, approval_level, approver_user_ids, stage_entered_at FROM expense_claims
      WHERE status = 'submitted' AND escalated_at IS NULL AND stage_entered_at < $1 ORDER BY stage_entered_at ASC LIMIT $2`,
    [new Date(now.getTime() - DAY).toISOString(), Math.min(Math.max(limit, 1), 1000)]
  );
  const policy = await policyCache();
  let escalated = 0;
  for (const r of rows) {
    const cfg = await policy(r.user_id);
    if (!r.stage_entered_at || new Date(r.stage_entered_at).getTime() > now.getTime() - cfg.approval.escalate_after_days * DAY) continue;
    let approvers: string[] = [];
    try {
      approvers = JSON.parse(r.approver_user_ids ?? "[]") as string[];
    } catch {
      approvers = [];
    }
    const fallback = timeoutFallback(cfg, { stage: r.approval_stage, level: Number(r.approval_level), approvers }, r.claimant_user_id);
    const upd = await query<{ id: string }>(
      `UPDATE expense_claims SET escalated_at = $3, approver_user_ids = COALESCE($4, approver_user_ids), updated_at = NOW()
        WHERE user_id = $1 AND id = $2 AND status = 'submitted' AND escalated_at IS NULL AND approval_stage = $5 AND approval_level = $6 RETURNING id`,
      [r.user_id, r.id, now.toISOString(), fallback ? JSON.stringify(fallback) : null, r.approval_stage, r.approval_level]
    );
    if (upd.length === 0) continue;
    await query(
      `INSERT INTO expense_claim_approvals (id, user_id, claim_id, stage, level, approver_user_id, decision, comment, rejected_item_ids, amount_minor)
       VALUES ($6, $1, $2, $3, $4, NULL, 'escalated', $5, '[]', 0)`,
      [r.user_id, r.id, r.approval_stage, r.approval_level, `No decision after ${cfg.approval.escalate_after_days} days${fallback ? "; moved to the fallback approvers" : ""}.`, randomUUID()]
    ).catch(() => undefined);
    await notify(r.user_id, `Expense claim waiting too long: ${r.title}`, `No decision after ${cfg.approval.escalate_after_days} days at the ${r.approval_stage} step${fallback ? "; it moved to the next approver group" : ""}.`);
    escalated++;
  }
  return { scanned: rows.length, escalated };
}

/** Cron entry point: `await runSpendCron()` from the hourly block of /api/cron/agents. */
export async function runSpendCron(now = new Date()): Promise<{ reminders: number; escalations: number }> {
  const [r, e] = await Promise.all([remindStaleDrafts(now).catch(() => ({ reminded: 0 })), escalateStaleApprovals(now).catch(() => ({ escalated: 0 }))]);
  return { reminders: r.reminded, escalations: e.escalated };
}

import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { isWorkspaceMember } from "@/lib/auth/members";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { createTask } from "@/lib/tasks/store";
import { ContractError, noticeDeadline, reminderWindowOpen, todayIso } from "./pure";
import type { ObligationCreateSchema, ObligationPatchSchema } from "./schemas";
import { dateOnly, memberEmail, requireContract } from "./store";
import { OBLIGATION_KINDS, OBLIGATION_STATUSES, type ContractDTO, type ObligationDTO, type ObligationKind, type ObligationStatus } from "./types";

/** Obligations & key dates (manual, AI-suggested-then-confirmed, or system-generated) and their reminders. */

type Ts = string | Date;
const iso = (v: Ts): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

interface Row {
  id: string;
  contract_id: string;
  kind: string;
  title: string;
  detail: string | null;
  due_date: Ts | null;
  remind_days_before: number | string;
  status: string;
  source: string;
  owner_user_id: string | null;
  reminded_at: Ts | null;
  task_id: string | null;
  created_at: Ts;
}
const COLS = `id, contract_id, kind, title, detail, due_date, remind_days_before, status, source, owner_user_id, reminded_at, task_id, created_at`;

function toDto(r: Row): ObligationDTO {
  return {
    id: r.id,
    contract_id: r.contract_id,
    kind: (OBLIGATION_KINDS as readonly string[]).includes(r.kind) ? (r.kind as ObligationKind) : "other",
    title: r.title,
    detail: r.detail,
    due_date: dateOnly(r.due_date),
    remind_days_before: Number(r.remind_days_before),
    status: (OBLIGATION_STATUSES as readonly string[]).includes(r.status) ? (r.status as ObligationStatus) : "open",
    source: r.source === "extracted" || r.source === "system" ? r.source : "manual",
    owner_user_id: r.owner_user_id,
    reminded_at: r.reminded_at === null ? null : iso(r.reminded_at),
    task_id: r.task_id,
    created_at: iso(r.created_at),
  };
}

export async function listObligations(dataId: string, contractId: string): Promise<ObligationDTO[]> {
  const rows = await query<Row>(`SELECT ${COLS} FROM contract_obligations WHERE user_id = $1 AND contract_id = $2 ORDER BY due_date ASC NULLS LAST, created_at ASC LIMIT 300`, [dataId, contractId]);
  return rows.map(toDto);
}

async function assertOwner(dataId: string, ownerId: string | null | undefined): Promise<void> {
  if (ownerId && !(await isWorkspaceMember(dataId, ownerId))) throw new ContractError("owner_user_id is not a member of this workspace");
}

export async function createObligation(dataId: string, contractId: string, input: z.infer<typeof ObligationCreateSchema>, actorId: string | null): Promise<ObligationDTO> {
  const c = await requireContract(dataId, contractId);
  await assertOwner(dataId, input.owner_user_id);
  const count = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM contract_obligations WHERE user_id = $1 AND contract_id = $2`, [dataId, contractId]);
  if (Number(count?.n ?? 0) >= 300) throw new ContractError("A contract can hold up to 300 obligations");
  const id = randomUUID();
  const row = await queryOne<Row>(
    `INSERT INTO contract_obligations (id, user_id, contract_id, kind, title, detail, due_date, remind_days_before, status, source, owner_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9,$10) RETURNING ${COLS}`,
    [id, dataId, contractId, input.kind, input.title.trim(), input.detail ?? null, input.due_date ?? null, input.remind_days_before ?? 14, input.source ?? "manual", input.owner_user_id ?? c.owner_user_id]
  );
  if (!row) throw new Error("obligation insert returned no row");
  void recordAudit({ dataId, userId: actorId }, { action: "contract.obligation_added", entity: "contract", entityId: contractId, after: { obligation: id, kind: input.kind, title: input.title, due_date: input.due_date ?? null, source: input.source ?? "manual" } });
  return toDto(row);
}

export async function updateObligation(dataId: string, id: string, patch: z.infer<typeof ObligationPatchSchema>, actorId: string | null): Promise<ObligationDTO> {
  if (patch.owner_user_id !== undefined) await assertOwner(dataId, patch.owner_user_id);
  const sets: string[] = [];
  const values: unknown[] = [dataId, id];
  const set = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.kind !== undefined) set("kind", patch.kind);
  if (patch.title !== undefined) set("title", patch.title.trim());
  if (patch.detail !== undefined) set("detail", patch.detail);
  if (patch.due_date !== undefined) {
    set("due_date", patch.due_date);
    sets.push("reminded_at = NULL"); // a moved date re-arms the reminder
  }
  if (patch.remind_days_before !== undefined) set("remind_days_before", patch.remind_days_before);
  if (patch.owner_user_id !== undefined) set("owner_user_id", patch.owner_user_id);
  if (patch.status !== undefined) set("status", patch.status);
  if (sets.length === 0) throw new ContractError("Nothing to update");
  sets.push("updated_at = NOW()");
  const row = await queryOne<Row>(`UPDATE contract_obligations SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 RETURNING ${COLS}`, values);
  if (!row) throw new ContractError("Obligation not found", 404, "not_found");
  void recordAudit({ dataId, userId: actorId }, { action: "contract.obligation_updated", entity: "contract", entityId: row.contract_id, after: { obligation: id, fields: Object.keys(patch) } });
  return toDto(row);
}

export async function deleteObligation(dataId: string, id: string, actorId: string | null): Promise<boolean> {
  const rows = await query<{ id: string; contract_id: string }>(`DELETE FROM contract_obligations WHERE user_id = $1 AND id = $2 RETURNING id, contract_id`, [dataId, id]);
  if (rows[0]) void recordAudit({ dataId, userId: actorId }, { action: "contract.obligation_removed", entity: "contract", entityId: rows[0].contract_id, after: { obligation: id } });
  return rows.length > 0;
}

/**
 * (Re)generate the system key dates for the current term: notice deadline and
 * renewal/expiry date. Previous open system dates are closed first so a
 * renewal never leaves stale reminders behind.
 */
export async function syncSystemObligations(dataId: string, c: ContractDTO): Promise<ObligationDTO[]> {
  await query(`UPDATE contract_obligations SET status = 'done', updated_at = NOW() WHERE user_id = $1 AND contract_id = $2 AND source = 'system' AND status = 'open'`, [dataId, c.id]);
  if (!c.end_date) return [];
  const out: ObligationDTO[] = [];
  const insert = async (kind: ObligationKind, title: string, due: string, detail: string, remind: number) => {
    const row = await queryOne<Row>(
      `INSERT INTO contract_obligations (id, user_id, contract_id, kind, title, detail, due_date, remind_days_before, status, source, owner_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open','system',$9) RETURNING ${COLS}`,
      [randomUUID(), dataId, c.id, kind, title, detail, due, remind, c.owner_user_id]
    );
    if (row) out.push(toDto(row));
  };
  const notice = noticeDeadline(c.end_date, c.notice_period_days);
  if (notice && c.notice_period_days && c.notice_period_days > 0) {
    await insert("notice", `Notice deadline: ${c.number}`, notice, `Last day to give ${c.notice_period_days} days' notice of non-renewal or termination (term ends ${c.end_date}).`, 30);
  }
  if (c.auto_renew) await insert("renewal", `Auto-renews: ${c.number}`, c.end_date, `Renews automatically for ${c.renewal_term_months ?? 12} months unless notice is given.`, 30);
  else await insert("expiry", `Expires: ${c.number}`, c.end_date, "Renew or let expire.", 30);
  return out;
}

/* ─── reminders (cron) ──────────────────────────────────────────────────── */

interface DueRow extends Row {
  user_id: string;
  c_number: string;
  c_title: string;
  c_status: string;
  c_owner: string | null;
  c_end: Ts | null;
}

export interface ReminderResult {
  checked: number;
  reminded: number;
  tasks: number;
  renewal_due_events: number;
}

/**
 * Fire each open obligation's reminder once, from `due − remind_days_before`:
 * a task for the owner, an in-app alert, an email when the owner has one, and
 * `contract.renewal_due` for notice / renewal / expiry dates. The claim is a
 * conditional UPDATE on `reminded_at IS NULL`, so overlapping ticks fire once.
 */
export async function sendObligationReminders(limit = 200, now: Date = new Date()): Promise<ReminderResult> {
  const today = todayIso(now);
  // Only rows whose own window is open, so reminders that are not due yet never fill the batch.
  const rows = await query<DueRow>(
    `SELECT o.id, o.user_id, o.contract_id, o.kind, o.title, o.detail, o.due_date, o.remind_days_before, o.status, o.source, o.owner_user_id, o.reminded_at, o.task_id, o.created_at,
            c.number AS c_number, c.title AS c_title, c.status AS c_status, c.owner_user_id AS c_owner, c.end_date AS c_end
       FROM contract_obligations o JOIN contracts c ON c.id = o.contract_id AND c.user_id = o.user_id
      WHERE o.status = 'open' AND o.reminded_at IS NULL AND o.due_date IS NOT NULL AND o.due_date <= ($1::date + GREATEST(o.remind_days_before, 0))
        AND c.status = ANY($2::text[])
      ORDER BY o.due_date ASC LIMIT $3`,
    [today, ["signed", "active", "renewed"], Math.min(Math.max(limit, 1), 1000)]
  );
  const result: ReminderResult = { checked: rows.length, reminded: 0, tasks: 0, renewal_due_events: 0 };
  for (const r of rows) {
    const due = dateOnly(r.due_date);
    if (!due || !reminderWindowOpen(due, today, Number(r.remind_days_before))) continue;
    const claimed = await query<{ id: string }>(`UPDATE contract_obligations SET reminded_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND reminded_at IS NULL AND status = 'open' RETURNING id`, [r.id, r.user_id]);
    if (claimed.length === 0) continue;
    result.reminded++;
    const owner = r.owner_user_id ?? r.c_owner;
    const label = `${r.title} — due ${due}`;
    const href = `/contracts?id=${r.contract_id}`;
    try {
      let task;
      try {
        task = await createTask(r.user_id, { title: `[${r.c_number}] ${label}`.slice(0, 300), due_at: new Date(`${due}T17:00:00Z`).toISOString(), assignee_id: owner, priority: r.kind === "notice" ? "high" : "normal" }, "contracts");
      } catch {
        task = await createTask(r.user_id, { title: `[${r.c_number}] ${label}`.slice(0, 300), due_at: new Date(`${due}T17:00:00Z`).toISOString(), priority: "normal" }, "contracts");
      }
      await query(`UPDATE contract_obligations SET task_id = $3 WHERE id = $1 AND user_id = $2`, [r.id, r.user_id, String(task.id)]);
      result.tasks++;
    } catch (err) {
      console.error("[contracts] reminder task failed", err);
    }
    const recipient = owner ?? r.user_id;
    const data = { kind: "contract_reminder", contract_id: r.contract_id, obligation_id: r.id, href, category: "system", member_user_id: recipient };
    await enqueueNotification(r.user_id, { channel: "in_app", recipient, subject: `${r.c_number}: ${r.title}`, body: `${r.c_title}: ${label}.${r.detail ? ` ${r.detail}` : ""}`, data }).catch(() => undefined);
    const email = await memberEmail(r.user_id, owner);
    if (email) await enqueueNotification(r.user_id, { channel: "email", recipient: email, subject: `Reminder: ${r.c_number} ${r.title}`, body: `${r.c_title}\n${label}\n${r.detail ?? ""}\n\nOpen Contracts in KernelHub to renew, give notice or mark this done.`, data }).catch(() => undefined);
    if (r.kind === "notice" || r.kind === "renewal" || r.kind === "expiry") {
      void emitEvent(r.user_id, { type: "contract.renewal_due", entity: "contract", entityId: r.contract_id, data: { number: r.c_number, title: r.c_title, kind: r.kind, due_date: due, end_date: dateOnly(r.c_end), obligation_id: r.id } });
      result.renewal_due_events++;
    }
  }
  return result;
}

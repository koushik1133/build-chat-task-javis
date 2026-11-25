import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { tableExists } from "@/lib/table-exists";
import { notifyTeam } from "./notify";
import type { PaymentTarget } from "./objects";
import type { ProviderSignal } from "./types";

/** Disputes are recorded and the team is told. They are answered with the provider; the books are not changed here. */
export async function recordDispute(dataId: string, accountId: string, provider: string, d: Extract<ProviderSignal, { kind: "dispute" }>, target: PaymentTarget): Promise<void> {
  const before = await queryOne<{ id: string; status: string }>(`SELECT id, status FROM payment_disputes WHERE payment_account_id = $1 AND dispute_ref = $2`, [accountId, d.disputeRef]);
  // A closed dispute never reopens because an older event arrives late.
  if (before && before.status !== "open" && d.status === "open") return;
  const row = await queryOne<{ id: string }>(
    `INSERT INTO payment_disputes (id, user_id, payment_account_id, provider, dispute_ref, object_id, target_kind, target_id, invoice_id, amount_minor, currency, reason, status, due_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (payment_account_id, dispute_ref) DO UPDATE SET status = $13, reason = COALESCE($12, payment_disputes.reason), due_at = COALESCE($14, payment_disputes.due_at), updated_at = NOW() RETURNING id`,
    [randomUUID(), dataId, accountId, provider, d.disputeRef, d.paymentId, target.kind, target.id, target.invoiceId, d.amountMinor, d.currency, d.reason, d.status, d.dueAt]
  );
  if (before?.status === d.status) return;
  await emitEvent(dataId, { type: "payment.disputed", entity: target.invoiceId ? "invoice" : "payment_dispute", entityId: target.invoiceId ?? row?.id ?? d.disputeRef, data: { dispute_id: row?.id ?? null, status: d.status, reason: d.reason, amount_minor: d.amountMinor, currency: d.currency, target: target.kind, target_id: target.id } });
  await notifyTeam(dataId, d.status === "open" ? "A payment was disputed" : `A payment dispute was ${d.status === "won" ? "won" : d.status === "lost" ? "lost" : "closed"}`, "Answer disputes with your payment provider before their deadline. Details are under Settings, Payments.", { dispute_id: row?.id ?? null });
}

export interface DisputeDTO { id: string; provider: string; target_kind: string; target_id: string; invoice_id: string | null; amount_minor: number; currency: string; reason: string | null; status: string; due_at: string | null; created_at: string }
export async function listDisputes(dataId: string, limit = 50): Promise<DisputeDTO[]> {
  if (!(await tableExists("payment_disputes"))) return [];
  const rows = await query<Omit<DisputeDTO, "amount_minor" | "due_at" | "created_at"> & { amount_minor: string; due_at: string | Date | null; created_at: string | Date }>(
    `SELECT id, provider, target_kind, target_id, invoice_id, amount_minor, currency, reason, status, due_at, created_at FROM payment_disputes WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [dataId, Math.min(Math.max(limit, 1), 100)]
  );
  return rows.map((r) => ({ ...r, amount_minor: Number(r.amount_minor), due_at: r.due_at ? new Date(r.due_at).toISOString() : null, created_at: new Date(r.created_at).toISOString() }));
}

import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { toCsv } from "@/lib/export/csv";
import { minorDigitsFor, minorToText, storedMinor } from "@/lib/money/minor";
import { SpendError } from "./errors";
import { groupPayouts } from "./pure";
import { listClaims } from "./store";
import type { ClaimDTO, ReimbursementDTO, ReimbursementMethod } from "./types";

/**
 * Reimbursement batches: finance picks approved claims, exports a payout CSV
 * (bank transfer), hands them to payroll, or pays cash — then marks the batch
 * paid, which marks every claim in it paid (claim.paid).
 */

interface BatchRow {
  id: string;
  method: ReimbursementMethod;
  status: "scheduled" | "paid";
  currency: string;
  total_minor: string | number;
  claim_count: number;
  reference: string | null;
  paid_at: string | Date | null;
  created_at: string | Date;
  amount_scale: number | null;
}

function toDTO(r: BatchRow): ReimbursementDTO {
  const { amount_scale, ...rest } = r;
  return { ...rest, total_minor: storedMinor(Number(r.total_minor), r.currency, amount_scale), claim_count: Number(r.claim_count), paid_at: r.paid_at ? new Date(r.paid_at).toISOString() : null, created_at: new Date(r.created_at).toISOString() };
}

const COLS = `id, method, status, currency, total_minor, claim_count, reference, paid_at, created_at, amount_scale`;

export async function listBatches(dataId: string, limit = 50): Promise<ReimbursementDTO[]> {
  const rows = await query<BatchRow>(`SELECT ${COLS} FROM expense_reimbursements WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`, [dataId, Math.min(Math.max(limit, 1), 200)]);
  return rows.map(toDTO);
}

export async function getBatch(dataId: string, id: string): Promise<(ReimbursementDTO & { claims: ClaimDTO[] }) | null> {
  const row = await queryOne<BatchRow>(`SELECT ${COLS} FROM expense_reimbursements WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!row) return null;
  return { ...toDTO(row), claims: await listClaims(dataId, { reimbursementId: id, limit: 500 }) };
}

/** Create a batch from approved, unpaid claims (one currency per batch). Claims already batched are skipped atomically. */
export async function createBatch(dataId: string, input: { claim_ids: string[]; method: ReimbursementMethod; reference?: string | null }, actorId: string | null): Promise<ReimbursementDTO & { claims: ClaimDTO[] }> {
  const ids = [...new Set(input.claim_ids)].slice(0, 500);
  if (ids.length === 0) throw new SpendError(400, "Pick at least one approved claim.");
  const candidates = await query<{ id: string; currency: string }>(
    `SELECT id, currency FROM expense_claims WHERE user_id = $1 AND id = ANY($2::text[]) AND status = 'approved' AND reimbursement_id IS NULL AND reimbursable_minor > 0`,
    [dataId, ids]
  );
  if (candidates.length === 0) throw new SpendError(409, "None of those claims are approved and waiting for payment.");
  const currencies = [...new Set(candidates.map((c) => c.currency))];
  if (currencies.length > 1) throw new SpendError(400, `A batch pays one currency; these claims use ${currencies.join(", ")}.`);
  const { convertClaim } = await import("@/lib/money/legacy-scale");
  for (const c of candidates) await convertClaim(dataId, c.id);
  const id = randomUUID();
  await query(
    `INSERT INTO expense_reimbursements (id, user_id, method, status, currency, total_minor, claim_count, reference, created_by, amount_scale) VALUES ($1, $2, $3, 'scheduled', $4, 0, 0, $5, $6, $7)`,
    [id, dataId, input.method, currencies[0], input.reference ?? null, actorId, minorDigitsFor(currencies[0])]
  );
  const claimed = await withRetry(() =>
    query<{ id: string; reimbursable_minor: string | number }>(
      `UPDATE expense_claims SET reimbursement_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = ANY($2::text[]) AND status = 'approved' AND reimbursement_id IS NULL AND reimbursable_minor > 0 RETURNING id, reimbursable_minor`,
      [dataId, candidates.map((c) => c.id), id]
    )
  );
  if (claimed.length === 0) {
    await query(`DELETE FROM expense_reimbursements WHERE user_id = $1 AND id = $2`, [dataId, id]);
    throw new SpendError(409, "Those claims were batched by someone else a moment ago.");
  }
  const total = claimed.reduce((s, c) => s + Number(c.reimbursable_minor), 0);
  await query(`UPDATE expense_reimbursements SET total_minor = $3, claim_count = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, total, claimed.length]);
  const out = await getBatch(dataId, id);
  if (!out) throw new Error("batch vanished");
  return out;
}

/** Mark a batch paid: every claim in it becomes `paid` and emits claim.paid. Idempotent per batch. */
export async function markBatchPaid(dataId: string, id: string, input: { reference?: string | null; paid_at?: string | null }): Promise<ReimbursementDTO & { claims: ClaimDTO[] }> {
  const { convertClaim } = await import("@/lib/money/legacy-scale");
  for (const c of await query<{ id: string }>(`SELECT id FROM expense_claims WHERE user_id = $1 AND reimbursement_id = $2 AND amount_scale IS NULL LIMIT 500`, [dataId, id])) await convertClaim(dataId, c.id);
  const paidAt = input.paid_at ?? new Date().toISOString();
  type PaidClaim = { id: string; title: string; staff_id: string | null; reimbursable_minor: string | number; currency: string };
  let method: string | null = null;
  let paid: PaidClaim[] = [];
  // Batch and claims flip together: a paid batch can never hold claims that still look unpaid.
  await withRetry(() =>
    transaction(async (client) => {
      method = null;
      paid = [];
      const b = await client.query<{ method: string }>(
        `UPDATE expense_reimbursements SET status = 'paid', paid_at = $3, reference = COALESCE($4, reference), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'scheduled' RETURNING method`,
        [dataId, id, paidAt, input.reference ?? null]
      );
      if (b.rows.length === 0) return;
      method = b.rows[0].method;
      paid = (
        await client.query<PaidClaim>(
          `UPDATE expense_claims SET status = 'paid', paid_at = $3, updated_at = NOW() WHERE user_id = $1 AND reimbursement_id = $2 AND status = 'approved' RETURNING id, title, staff_id, reimbursable_minor, currency`,
          [dataId, id, paidAt]
        )
      ).rows;
    })
  );
  if (method === null) {
    if (await queryOne(`SELECT 1 FROM expense_reimbursements WHERE user_id = $1 AND id = $2`, [dataId, id])) throw new SpendError(409, "This batch is already paid.");
    throw new SpendError(404, "Batch not found.");
  }
  for (const c of paid) {
    void emitEvent(dataId, { type: "claim.paid", entity: "expense_claim", entityId: c.id, data: { title: c.title, staff_id: c.staff_id, amount_minor: Number(c.reimbursable_minor), currency: c.currency, method, reimbursement_id: id } });
  }
  const out = await getBatch(dataId, id);
  if (!out) throw new Error("batch vanished");
  return out;
}

export const PAYOUT_CSV_COLUMNS = [
  { key: "payee", label: "Payee" },
  { key: "email", label: "Email" },
  { key: "staff_id", label: "Staff ID" },
  { key: "amount", label: "Amount" },
  { key: "currency", label: "Currency" },
  { key: "claims", label: "Claims" },
  { key: "reference", label: "Reference" },
  { key: "method", label: "Method" },
];

/** Payout file: one line per payee (sum of their claims in the batch). Spreadsheet formula injection is guarded by toCsv. */
export async function batchCsv(dataId: string, id: string): Promise<string | null> {
  const batch = await getBatch(dataId, id);
  if (!batch) return null;
  const staffIds = [...new Set(batch.claims.map((c) => c.staff_id).filter((s): s is string => Boolean(s)))];
  const emails = new Map<string, string | null>();
  if (staffIds.length) {
    const rows = await query<{ id: string; email: string | null }>(`SELECT id, email FROM staff_profiles WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, staffIds]).catch(() => []);
    for (const r of rows) emails.set(r.id, r.email);
  }
  const lines = groupPayouts(
    batch.claims.map((c) => ({ id: c.id, staff_id: c.staff_id, claimant_user_id: c.claimant_user_id, payee: c.staff_name ?? c.claimant_user_id ?? "Unknown", email: c.staff_id ? emails.get(c.staff_id) ?? null : null, reimbursable_minor: c.reimbursable_minor, currency: c.currency }))
  );
  return toCsv(
    lines.map((l) => ({ payee: l.payee, email: l.email ?? "", staff_id: l.staff_id ?? "", amount: minorToText(l.amount_minor, l.currency), currency: l.currency, claims: l.claim_ids.join(" "), reference: batch.reference ?? `KH-${batch.id.slice(0, 8)}`, method: batch.method })),
    PAYOUT_CSV_COLUMNS,
    { bom: true }
  );
}

/**
 * Payroll hook: reimbursement totals per staff id for `method = payroll`
 * batches scheduled or paid in [fromIso, toIso). Read by the payroll export.
 */
export async function payrollReimbursements(dataId: string, fromIso: string, toIso: string): Promise<Map<string, number>> {
  const rows = await query<{ staff_id: string; total: string | number }>(
    `SELECT c.staff_id, SUM(c.reimbursable_minor) AS total FROM expense_claims c
      WHERE c.user_id = $1 AND c.staff_id IS NOT NULL AND c.reimbursement_id IN (
        SELECT id FROM expense_reimbursements WHERE user_id = $1 AND method = 'payroll' AND COALESCE(paid_at, created_at) >= $2 AND COALESCE(paid_at, created_at) < $3)
      GROUP BY c.staff_id`,
    [dataId, fromIso, toIso]
  ).catch(() => []);
  return new Map(rows.map((r) => [r.staff_id, Number(r.total)]));
}

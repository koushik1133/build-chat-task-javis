import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";

/** Which of the workspace's records a provider object belongs to. Everything is keyed by (workspace, account). */

export type PaymentTarget = { kind: "invoice" | "deposit" | "donation"; id: string; invoiceId: string | null; providerRef: string };

/** Remember the payment behind a checkout, so that refunds and disputes naming it find their record. */
export async function rememberObject(dataId: string, accountId: string, objectId: string, target: { kind: PaymentTarget["kind"]; id: string }): Promise<void> {
  await query(
    `INSERT INTO payment_objects (id, user_id, payment_account_id, object_id, target_kind, target_id) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (payment_account_id, object_id) DO NOTHING`,
    [randomUUID(), dataId, accountId, objectId.slice(0, 200), target.kind, target.id]
  );
}

async function load(dataId: string, accountId: string, kind: string, id: string): Promise<PaymentTarget | null> {
  if (kind === "invoice") {
    const r = await queryOne<{ id: string; invoice_id: string; provider_ref: string | null }>(
      `SELECT p.id, p.invoice_id, p.provider_ref FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id AND i.user_id = $2 WHERE p.id = $1 AND p.payment_account_id = $3`,
      [id, dataId, accountId]
    );
    return r ? { kind: "invoice", id: r.id, invoiceId: r.invoice_id, providerRef: r.provider_ref ?? r.id } : null;
  }
  const table = kind === "deposit" ? "deposits" : "fund_donations";
  const r = await queryOne<{ id: string; provider_ref: string | null }>(`SELECT id, provider_ref FROM ${table} WHERE id = $1 AND user_id = $2 AND payment_account_id = $3`, [id, dataId, accountId]);
  return r ? { kind: kind === "deposit" ? "deposit" : "donation", id: r.id, invoiceId: null, providerRef: r.provider_ref ?? r.id } : null;
}

/** Null when the object is not one of this workspace's payments through this account. */
export async function targetOf(dataId: string, accountId: string, objectId: string): Promise<PaymentTarget | null> {
  const known = await queryOne<{ target_kind: string; target_id: string }>(`SELECT target_kind, target_id FROM payment_objects WHERE user_id = $1 AND payment_account_id = $2 AND object_id = $3`, [dataId, accountId, objectId]);
  if (known) return load(dataId, accountId, known.target_kind, known.target_id);
  const inv = await queryOne<{ id: string }>(
    `SELECT p.id FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id AND i.user_id = $1 WHERE p.payment_account_id = $2 AND p.provider_ref = $3 AND p.status = 'succeeded' ORDER BY p.created_at ASC LIMIT 1`,
    [dataId, accountId, objectId]
  );
  if (inv) return load(dataId, accountId, "invoice", inv.id);
  const dep = await queryOne<{ id: string }>(`SELECT id FROM deposits WHERE user_id = $1 AND payment_account_id = $2 AND provider_ref = $3 ORDER BY created_at ASC LIMIT 1`, [dataId, accountId, objectId]);
  if (dep) return load(dataId, accountId, "deposit", dep.id);
  const don = await queryOne<{ id: string }>(`SELECT id FROM fund_donations WHERE user_id = $1 AND payment_account_id = $2 AND provider_ref = $3 LIMIT 1`, [dataId, accountId, objectId]);
  return don ? load(dataId, accountId, "donation", don.id) : null;
}

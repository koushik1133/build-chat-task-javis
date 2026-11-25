import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { parseCsv, rowsToObjects } from "@/lib/import/parse";
import { minorDigitsFor, storedMinor } from "@/lib/money/minor";
import { SpendError } from "./errors";
import { cardDedupeKey, mapCardRows, pickMatches, scoreCardMatch, type MatchCandidate } from "./pure";
import { refreshClaim, ymd } from "./store";
import type { CardTxnDTO } from "./types";

/**
 * Corporate card statements: CSV → card transactions → matched to claim
 * items (exact amount in the original currency, ±5 days, merchant similarity).
 * A matched item is company-paid, so it stops counting as reimbursable.
 */

interface TxnRow {
  id: string;
  import_batch: string;
  card_last4: string | null;
  posted_on: string | Date;
  merchant: string;
  amount_minor: string | number;
  currency: string;
  description: string | null;
  status: CardTxnDTO["status"];
  matched_item_id: string | null;
  match_score: number | null;
  amount_scale: number | null;
}

const toDTO = ({ amount_scale, ...r }: TxnRow): CardTxnDTO => ({ ...r, posted_on: ymd(r.posted_on) as string, amount_minor: storedMinor(Number(r.amount_minor), r.currency, amount_scale), match_score: r.match_score === null ? null : Number(r.match_score) });
const COLS = `id, import_batch, card_last4, posted_on, merchant, amount_minor, currency, description, status, matched_item_id, match_score, amount_scale`;

export async function listCardTxns(dataId: string, opts: { status?: CardTxnDTO["status"] | null; limit?: number } = {}): Promise<CardTxnDTO[]> {
  const params: unknown[] = [dataId];
  let where = `user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    where += ` AND status = $2`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 1000));
  return (await query<TxnRow>(`SELECT ${COLS} FROM expense_card_transactions WHERE ${where} ORDER BY posted_on DESC, id ASC LIMIT $${params.length}`, params)).map(toDTO);
}

export interface ImportResult {
  batch: string;
  inserted: number;
  duplicates: number;
  skipped: number;
  errors: Array<{ row: number; error: string }>;
  matched: number;
}

/** Import a statement CSV (≤ 5,000 lines). Re-importing the same statement is a no-op (dedupe key per line). */
export async function importCardCsv(dataId: string, csv: string, opts: { currency: string; dayFirst?: boolean }): Promise<ImportResult> {
  const parsed = parseCsv(csv, { maxRows: 5000 });
  if (parsed.headers.length === 0) throw new SpendError(400, "The file has no header row.");
  const mapped = mapCardRows(rowsToObjects(parsed), parsed.headers, opts);
  if (mapped.rows.length === 0 && mapped.errors.length > 0 && mapped.errors[0].row === 0) throw new SpendError(400, mapped.errors[0].error);
  // Rows imported before amounts used real minor units get their figures and dedupe keys converted first, so a re-import still matches them.
  const { convertLegacyScale } = await import("@/lib/money/legacy-scale");
  for (let i = 0; i < 20 && !(await convertLegacyScale(dataId, { tables: ["expense_card_transactions"], limit: 500 })).done; i++);
  const batch = randomUUID();
  let inserted = 0;
  for (let i = 0; i < mapped.rows.length; i += 200) {
    const chunk = mapped.rows.slice(i, i + 200);
    const values: string[] = [];
    const params: unknown[] = [];
    for (const r of chunk) {
      const b = params.length;
      params.push(randomUUID(), dataId, batch, r.card_last4, r.posted_on, r.merchant, r.amount_minor, r.currency, r.description, cardDedupeKey(r), minorDigitsFor(r.currency));
      values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, 'unmatched', $${b + 10}, $${b + 11})`);
    }
    const rows = await query<{ id: string }>(
      `INSERT INTO expense_card_transactions (id, user_id, import_batch, card_last4, posted_on, merchant, amount_minor, currency, description, status, dedupe_key, amount_scale)
       VALUES ${values.join(", ")} ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`,
      params
    );
    inserted += rows.length;
  }
  const matched = await autoMatch(dataId);
  return { batch, inserted, duplicates: mapped.rows.length - inserted, skipped: mapped.skipped, errors: mapped.errors.slice(0, 50), matched };
}

async function candidateItems(dataId: string, from: string, to: string): Promise<Array<MatchCandidate & { claim_id: string }>> {
  const rows = await query<{ id: string; claim_id: string; spent_on: string | Date; merchant: string | null; original_amount_minor: string | number; original_currency: string }>(
    `SELECT id, claim_id, spent_on, merchant, original_amount_minor, original_currency FROM expense_claim_items
      WHERE user_id = $1 AND kind = 'expense' AND card_txn_id IS NULL AND paid_by = 'personal' AND status <> 'rejected' AND expense_id IS NULL
        AND spent_on >= ($2::date - 5) AND spent_on <= ($3::date + 5) LIMIT 5000`,
    [dataId, from, to]
  );
  return rows.map((r) => ({ id: r.id, claim_id: r.claim_id, spent_on: ymd(r.spent_on) as string, merchant: r.merchant, original_amount_minor: Number(r.original_amount_minor), original_currency: r.original_currency }));
}

/** Match every unmatched transaction that has one clear candidate. Returns matches applied. */
export async function autoMatch(dataId: string): Promise<number> {
  const txns = await listCardTxns(dataId, { status: "unmatched", limit: 1000 });
  if (txns.length === 0) return 0;
  const dates = txns.map((t) => t.posted_on).sort();
  const items = await candidateItems(dataId, dates[0], dates[dates.length - 1]);
  const picks = pickMatches(txns, items);
  let applied = 0;
  for (const p of picks) {
    try {
      await matchTxn(dataId, p.txn_id, p.item_id, p.score);
      applied++;
    } catch {
      /* raced or no longer eligible: leave for manual review */
    }
  }
  return applied;
}

/** Suggested items for one transaction (best first), for manual matching. */
export async function suggestionsFor(dataId: string, txnId: string): Promise<Array<{ item_id: string; claim_id: string; score: number; merchant: string | null; spent_on: string; amount_minor: number }>> {
  const t = await queryOne<TxnRow>(`SELECT ${COLS} FROM expense_card_transactions WHERE user_id = $1 AND id = $2`, [dataId, txnId]);
  if (!t) throw new SpendError(404, "Transaction not found.");
  const dto = toDTO(t);
  const items = await candidateItems(dataId, dto.posted_on, dto.posted_on);
  return items
    .map((i) => ({ item_id: i.id, claim_id: i.claim_id, score: scoreCardMatch(dto, i), merchant: i.merchant, spent_on: i.spent_on, amount_minor: i.original_amount_minor }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
}

export async function matchTxn(dataId: string, txnId: string, itemId: string, score: number | null = null): Promise<CardTxnDTO> {
  const item = await queryOne<{ claim_id: string; status: string; kind: string; expense_id: string | null }>(`SELECT claim_id, status, kind, expense_id FROM expense_claim_items WHERE user_id = $1 AND id = $2`, [dataId, itemId]);
  if (!item) throw new SpendError(404, "Claim item not found.");
  if (item.kind !== "expense" || item.status === "rejected") throw new SpendError(400, "Only live receipt lines can be matched to a card transaction.");
  // Once the claim is in a payout batch its figures are final: matching now would leave a batch that pays more than the claim says.
  const claim = await queryOne<{ status: string; reimbursement_id: string | null }>(`SELECT status, reimbursement_id FROM expense_claims WHERE user_id = $1 AND id = $2`, [dataId, item.claim_id]);
  if (claim?.reimbursement_id || claim?.status === "paid") throw new SpendError(409, "That claim is already in a reimbursement batch.");
  const claimed = await withRetry(() =>
    query<{ id: string }>(`UPDATE expense_card_transactions SET status = 'matched', matched_item_id = $3, match_score = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'unmatched' RETURNING id`, [dataId, txnId, itemId, score])
  );
  if (claimed.length === 0) throw new SpendError(409, "This transaction is already matched or ignored.");
  const linked = await query<{ id: string }>(`UPDATE expense_claim_items SET card_txn_id = $3, paid_by = 'company_card', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND card_txn_id IS NULL RETURNING id`, [dataId, itemId, txnId]);
  if (linked.length === 0) {
    await query(`UPDATE expense_card_transactions SET status = 'unmatched', matched_item_id = NULL, match_score = NULL WHERE user_id = $1 AND id = $2`, [dataId, txnId]);
    throw new SpendError(409, "That item is already matched to another transaction.");
  }
  await refreshClaim(dataId, item.claim_id);
  return toDTO((await queryOne<TxnRow>(`SELECT ${COLS} FROM expense_card_transactions WHERE user_id = $1 AND id = $2`, [dataId, txnId])) as TxnRow);
}

/** Undo a match (or un-ignore). Paid/batched claims keep their reimbursement figures — finance reverses those by hand. */
export async function unmatchTxn(dataId: string, txnId: string): Promise<CardTxnDTO> {
  const t = await queryOne<TxnRow>(`SELECT ${COLS} FROM expense_card_transactions WHERE user_id = $1 AND id = $2`, [dataId, txnId]);
  if (!t) throw new SpendError(404, "Transaction not found.");
  if (t.matched_item_id) {
    const item = await queryOne<{ claim_id: string }>(
      `UPDATE expense_claim_items SET card_txn_id = NULL, paid_by = 'personal', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND card_txn_id = $3 RETURNING claim_id`,
      [dataId, t.matched_item_id, txnId]
    );
    if (item) {
      const claim = await queryOne<{ status: string; reimbursement_id: string | null }>(`SELECT status, reimbursement_id FROM expense_claims WHERE user_id = $1 AND id = $2`, [dataId, item.claim_id]);
      if (claim && !claim.reimbursement_id) await refreshClaim(dataId, item.claim_id);
    }
  }
  await query(`UPDATE expense_card_transactions SET status = 'unmatched', matched_item_id = NULL, match_score = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, txnId]);
  return toDTO((await queryOne<TxnRow>(`SELECT ${COLS} FROM expense_card_transactions WHERE user_id = $1 AND id = $2`, [dataId, txnId])) as TxnRow);
}

export async function ignoreTxn(dataId: string, txnId: string): Promise<CardTxnDTO> {
  const rows = await query<TxnRow>(`UPDATE expense_card_transactions SET status = 'ignored', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'unmatched' RETURNING ${COLS}`, [dataId, txnId]);
  if (!rows[0]) throw new SpendError(409, "Only unmatched transactions can be ignored.");
  return toDTO(rows[0]);
}

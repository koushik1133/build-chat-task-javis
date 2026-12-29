import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { queryOne, transaction, withRetry } from "@/lib/dsql";

/**
 * Optimistic balance + unique-ref ledger shared by loyalty points and gift
 * cards (same pattern as src/lib/credits/ledger.ts): read the balance, apply a
 * conditional UPDATE on the expected value and append the ledger row, in one transaction. A
 * (user, kind, ref_kind, ref_id) triple posts at most once (checked up front
 * and enforced by a unique index), so retries and replays are harmless.
 */

export interface LedgerCfg {
  account: "loyalty_accounts" | "gift_cards";
  balanceCol: "balance" | "balance_minor";
  ledger: "loyalty_ledger" | "gift_card_ledger";
  accountFk: "account_id" | "gift_card_id";
  amountCol: "points" | "amount_minor";
  hasNote: boolean;
  /** Only accounts for which this SQL condition holds can be posted to; any other counts as not found. */
  only?: string;
}
export const LOYALTY_CFG: LedgerCfg = { account: "loyalty_accounts", balanceCol: "balance", ledger: "loyalty_ledger", accountFk: "account_id", amountCol: "points", hasNote: true };
export const GIFT_CFG: LedgerCfg = { account: "gift_cards", balanceCol: "balance_minor", ledger: "gift_card_ledger", accountFk: "gift_card_id", amountCol: "amount_minor", hasNote: false };
/** Gift cards the customer can still spend from (a used-up one works again once money is put on it). */
export const LIVE_GIFT_CFG: LedgerCfg = { ...GIFT_CFG, only: "status IN ('active', 'redeemed') AND (expires_at IS NULL OR expires_at > NOW())" };

export class AccountNotFoundError extends Error {
  constructor() {
    super("account not found");
    this.name = "AccountNotFoundError";
  }
}

export class InsufficientBalanceError extends Error {
  constructor(public readonly available: number) {
    super("Insufficient balance");
    this.name = "InsufficientBalanceError";
  }
}

export interface PostResult {
  id: string;
  balanceAfter: number;
  duplicate: boolean;
}

export interface PostEntry {
  kind: string;
  refKind?: string | null;
  refId?: string | null;
  note?: string | null;
}

function pgCode(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  const direct = "code" in err ? String((err as { code: unknown }).code) : "";
  const cause = "cause" in err ? (err as { cause?: { code?: unknown } }).cause : undefined;
  return direct || (cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "");
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function findExisting(cfg: LedgerCfg, dataId: string, entry: PostEntry): Promise<PostResult | null> {
  if (!entry.refKind || !entry.refId) return null;
  const row = await queryOne<{ id: string; balance_after: string | number }>(`SELECT id, balance_after FROM ${cfg.ledger} WHERE user_id = $1 AND kind = $2 AND ref_kind = $3 AND ref_id = $4`, [dataId, entry.kind, entry.refKind, entry.refId]);
  return row ? { id: row.id, balanceAfter: Number(row.balance_after), duplicate: true } : null;
}

/**
 * Written in the same transaction as the balance: both happen or neither. Throwing undoes both. It does not run when the
 * ref was already posted, so a caller that needs to know compares `ledgerId` with the id of the result.
 */
export type AlsoWrite = (c: PoolClient, ledgerId: string) => Promise<void>;

/** Apply a signed delta. Throws InsufficientBalanceError when the result would be negative. */
export async function postDelta(cfg: LedgerCfg, dataId: string, accountId: string, delta: number, entry: PostEntry, also?: AlsoWrite): Promise<PostResult> {
  const amount = Math.trunc(delta);
  if (!Number.isFinite(amount)) throw new Error("amount must be a finite integer");
  const dup = await findExisting(cfg, dataId, entry);
  if (dup) return dup;
  const only = cfg.only ? ` AND ${cfg.only}` : "";

  for (let attempt = 0; attempt < 6; attempt++) {
    const cur = await queryOne<{ b: string | number }>(`SELECT ${cfg.balanceCol} AS b FROM ${cfg.account} WHERE id = $1 AND user_id = $2${only}`, [accountId, dataId]);
    if (!cur) throw new AccountNotFoundError();
    const expected = Number(cur.b);
    const after = expected + amount;
    if (after < 0) throw new InsufficientBalanceError(expected);
    const id = randomUUID();
    let moved = false;
    try {
      // The balance and the row that explains it are written together: a crash leaves both or neither.
      await withRetry(() =>
        transaction(async (c) => {
          moved = false;
          const updated = await c.query(`UPDATE ${cfg.account} SET ${cfg.balanceCol} = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND ${cfg.balanceCol} = $4${only} RETURNING id`, [accountId, dataId, after, expected]);
          if (updated.rows.length === 0) return;
          if (cfg.hasNote) {
            await c.query(`INSERT INTO ${cfg.ledger} (id, user_id, ${cfg.accountFk}, kind, ${cfg.amountCol}, balance_after, ref_kind, ref_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, dataId, accountId, entry.kind, amount, after, entry.refKind ?? null, entry.refId ?? null, entry.note?.slice(0, 500) ?? null]);
          } else {
            await c.query(`INSERT INTO ${cfg.ledger} (id, user_id, ${cfg.accountFk}, kind, ${cfg.amountCol}, balance_after, ref_kind, ref_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, dataId, accountId, entry.kind, amount, after, entry.refKind ?? null, entry.refId ?? null]);
          }
          await also?.(c, id);
          moved = true;
        })
      );
    } catch (err) {
      if (pgCode(err) === "23505") {
        const again = await findExisting(cfg, dataId, entry);
        if (again) return again;
      }
      throw err;
    }
    if (!moved) {
      await sleep(15 * 2 ** attempt + Math.floor(Math.random() * 15));
      const now = await findExisting(cfg, dataId, entry);
      if (now) return now;
      continue;
    }
    return { id, balanceAfter: after, duplicate: false };
  }
  throw new Error("ledger contention: giving up after retries");
}

import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { getAccount, getLedgerSettings } from "@/lib/ledger/accounts";
import { autoMatch, lineHash } from "@/lib/ledger/reconcile";
import { LedgerError, addDaysYmd, isYmd, toYmd } from "@/lib/ledger/types";
import { decryptSecret, encryptSecret, isEncryptionConfigured, redactSecrets } from "@/lib/secure-store";
import { simulatedProvider } from "./simulated";
import { FeedError, type BankFeedProvider, type FeedInstitution, type FeedTransaction } from "./types";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Bank feeds: a connected bank writes ordinary bank_lines into ordinary
 * bank_statements (one per account and month), so matching, categorising and
 * reconciling work the same as for a CSV import.
 *
 *  - access tokens are encrypted (src/lib/secure-store) and never returned
 *  - a sync claims the account first (lease), and every line has a hash derived
 *    from the bank's own transaction id, so a line can only be stored once
 *  - a line already imported by CSV (same day, amount and description) is not added again
 */

const PROVIDERS = new Map<string, BankFeedProvider>([[simulatedProvider.id, simulatedProvider]]);

/** Register a provider (also used by tests). */
export function registerBankFeedProvider(p: BankFeedProvider): void {
  PROVIDERS.set(p.id, p);
}

export function defaultProviderId(): string {
  const want = process.env.BANK_FEED_PROVIDER?.trim();
  return want && PROVIDERS.has(want) ? want : simulatedProvider.id;
}

function provider(id: string): BankFeedProvider {
  const p = PROVIDERS.get(id);
  if (!p) throw new LedgerError(409, "provider_missing", "This bank connection uses a provider that is not available any more");
  return p;
}

const LEASE_MS = 5 * 60_000;
const SYNC_EVERY_MS = 6 * 3_600_000;
const MAX_PAGES = 12;
const MAX_HISTORY_DAYS = 365;

export interface FeedAccountDTO {
  id: string;
  link_id: string;
  name: string;
  mask: string | null;
  currency: string;
  account_id: string | null;
  account_name: string | null;
  auto_match: boolean;
  status: "unmapped" | "active" | "paused" | "disconnected";
  start_date: string | null;
  last_synced_at: string | null;
  last_error: string | null;
}
export interface FeedLinkDTO {
  id: string;
  provider: string;
  simulated: boolean;
  institution_name: string;
  status: "active" | "reauth" | "disconnected";
  last_error: string | null;
  created_at: string;
  accounts: FeedAccountDTO[];
}

interface LinkRow { id: string; user_id: string; provider: string; institution_name: string; token_enc: string | null; status: string; last_error: string | null; created_at: string | Date }
interface AccRow { id: string; user_id: string; link_id: string; external_id: string; name: string; mask: string | null; currency: string; account_id: string | null; account_name?: string | null; auto_match: boolean; status: string; start_date: string | null; cursor: string | null; last_synced_at: string | Date | null; last_error: string | null; failures: number }

const LINK_COLS = "id, user_id, provider, institution_name, token_enc, status, last_error, created_at";
const ACC_COLS = "f.id, f.user_id, f.link_id, f.external_id, f.name, f.mask, f.currency, f.account_id, f.auto_match, f.status, f.start_date::text AS start_date, f.cursor, f.last_synced_at, f.last_error, f.failures";
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

const toAccount = (r: AccRow): FeedAccountDTO => ({
  id: r.id, link_id: r.link_id, name: r.name, mask: r.mask, currency: r.currency, account_id: r.account_id, account_name: r.account_name ?? null, auto_match: r.auto_match === true,
  status: (["active", "paused", "disconnected"].includes(r.status) ? r.status : "unmapped") as FeedAccountDTO["status"], start_date: r.start_date, last_synced_at: iso(r.last_synced_at), last_error: r.last_error,
});

export function feedOptions(): { provider: string; label: string; simulated: boolean; available: boolean; reason: string | null } {
  const p = provider(defaultProviderId());
  const available = p.configured() && isEncryptionConfigured();
  return { provider: p.id, label: p.label, simulated: p.simulated, available, reason: available ? null : !isEncryptionConfigured() ? "CREDENTIAL_ENCRYPTION_KEY is not set, so bank tokens cannot be stored safely." : "No bank feed provider is set up on this deployment. Import a CSV instead." };
}

export async function listInstitutions(): Promise<FeedInstitution[]> {
  const p = provider(defaultProviderId());
  return p.configured() ? p.institutions() : [];
}

export async function listFeeds(dataId: string): Promise<FeedLinkDTO[]> {
  const [links, accs] = await Promise.all([
    query<LinkRow>(`SELECT ${LINK_COLS} FROM bank_feed_links WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [dataId]),
    query<AccRow>(`SELECT ${ACC_COLS}, a.name AS account_name FROM bank_feed_accounts f LEFT JOIN ledger_accounts a ON a.id = f.account_id AND a.user_id = f.user_id WHERE f.user_id = $1 ORDER BY f.name ASC LIMIT 500`, [dataId]),
  ]);
  return links.map((l) => ({
    id: l.id, provider: l.provider, simulated: PROVIDERS.get(l.provider)?.simulated ?? false, institution_name: l.institution_name, status: l.status === "reauth" || l.status === "disconnected" ? l.status : "active", last_error: l.last_error,
    created_at: iso(l.created_at) as string, accounts: accs.filter((a) => a.link_id === l.id).map(toAccount),
  }));
}

export const ConnectSchema = z.object({ institution_id: z.string().trim().min(1).max(100), public_token: z.string().trim().max(2000).nullable().optional() }).strict();

export async function connectBank(dataId: string, input: z.infer<typeof ConnectSchema>, actor: string): Promise<FeedLinkDTO> {
  if (!isEncryptionConfigured()) throw new LedgerError(409, "encryption_missing", "CREDENTIAL_ENCRYPTION_KEY is not set, so bank tokens cannot be stored safely");
  const p = provider(defaultProviderId());
  if (!p.configured()) throw new LedgerError(409, "not_configured", "No bank feed provider is set up on this deployment");
  const open = await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM bank_feed_links WHERE user_id = $1 AND status <> 'disconnected'`, [dataId]);
  if (Number(open?.n ?? 0) >= 20) throw new LedgerError(409, "too_many_connections", "Disconnect a bank before adding another one");
  const { base_currency } = await getLedgerSettings(dataId);
  let made: Awaited<ReturnType<BankFeedProvider["connect"]>>;
  try {
    made = await p.connect({ institution_id: input.institution_id, public_token: input.public_token ?? null, org_ref: `${dataId}|${randomUUID()}`, currency: base_currency });
  } catch (err) {
    if (err instanceof FeedError) throw new LedgerError(err.code === "invalid" ? 400 : 409, err.code, err.message);
    throw new LedgerError(502, "provider_error", "The bank connection could not be made. Try again later.");
  }
  const linkId = randomUUID();
  await query(`INSERT INTO bank_feed_links (id, user_id, provider, institution_name, token_enc, created_by) VALUES ($1, $2, $3, $4, $5, $6)`, [linkId, dataId, p.id, made.institution_name.slice(0, 200), encryptSecret(made.access_token), actor]);
  for (const a of made.accounts.slice(0, 50)) {
    await query(`INSERT INTO bank_feed_accounts (id, user_id, link_id, external_id, name, mask, currency) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (link_id, external_id) DO NOTHING`, [
      randomUUID(), dataId, linkId, a.external_id.slice(0, 200), a.name.slice(0, 200), a.mask ? a.mask.slice(-4) : null, a.currency.toUpperCase().slice(0, 3),
    ]);
  }
  await emitEvent(dataId, { type: "bank_feed.connected", entity: "bank_feed", entityId: linkId, data: { institution: made.institution_name, accounts: made.accounts.length } });
  return (await listFeeds(dataId)).find((l) => l.id === linkId) as FeedLinkDTO;
}

export const MapSchema = z
  .object({ account_id: z.string().min(1).max(100).nullable().optional(), start_date: CalendarDate.optional(), auto_match: z.boolean().optional(), paused: z.boolean().optional() })
  .strict();

async function getFeedAccount(dataId: string, id: string): Promise<AccRow> {
  const r = await queryOne<AccRow>(`SELECT ${ACC_COLS} FROM bank_feed_accounts f WHERE f.user_id = $1 AND f.id = $2`, [dataId, id]);
  if (!r) throw new LedgerError(404, "not_found", "Bank account not found");
  return r;
}

/** Choose the ledger bank account a feed writes to (one feed per ledger account), pause it, or stop it. */
export async function configureFeedAccount(dataId: string, id: string, input: z.infer<typeof MapSchema>): Promise<FeedAccountDTO> {
  const cur = await getFeedAccount(dataId, id);
  if (cur.status === "disconnected") throw new LedgerError(409, "disconnected", "This bank was disconnected");
  const today = toYmd(new Date());
  if (input.start_date && (!isYmd(input.start_date) || input.start_date > today || input.start_date < addDaysYmd(today, -MAX_HISTORY_DAYS))) throw new LedgerError(400, "invalid_date", `Choose a start date within the last ${MAX_HISTORY_DAYS} days`);
  const accountId = input.account_id === undefined ? cur.account_id : input.account_id;
  if (accountId) {
    const acc = await getAccount(dataId, accountId);
    if (!acc || acc.subtype !== "bank" || acc.type !== "asset" || acc.system_key === "cash_drawer") throw new LedgerError(400, "not_bank_account", "Choose a bank account from your chart of accounts");
    const currency = (acc.currency ?? (await getLedgerSettings(dataId)).base_currency).toUpperCase();
    if (currency !== cur.currency) throw new LedgerError(422, "currency_mismatch", `This bank account is in ${cur.currency} but the ledger account is in ${currency}`);
  }
  const status = !accountId ? "unmapped" : (input.paused ?? cur.status === "paused") ? "paused" : "active";
  const moved = accountId !== cur.account_id;
  try {
    await query(
      `UPDATE bank_feed_accounts SET account_id = $3, active_key = $3, status = $4, auto_match = COALESCE($5, auto_match), start_date = COALESCE($6::date, start_date, $7::date), cursor = CASE WHEN $8 THEN NULL ELSE cursor END, next_sync_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2`,
      [dataId, id, accountId, status, input.auto_match ?? null, input.start_date ?? null, addDaysYmd(today, -30), moved || Boolean(input.start_date && cur.start_date && input.start_date < cur.start_date)]
    );
  } catch (err) {
    const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
    if (code === "23505") throw new LedgerError(409, "account_taken", "Another bank feed already writes to that account");
    throw err;
  }
  const r = await queryOne<AccRow>(`SELECT ${ACC_COLS}, a.name AS account_name FROM bank_feed_accounts f LEFT JOIN ledger_accounts a ON a.id = f.account_id AND a.user_id = f.user_id WHERE f.user_id = $1 AND f.id = $2`, [dataId, id]);
  return toAccount(r as AccRow);
}

/** Disconnect: the token is erased first, then the provider is told. Imported lines stay. */
export async function disconnectBank(dataId: string, linkId: string): Promise<void> {
  const link = await queryOne<LinkRow>(`SELECT ${LINK_COLS} FROM bank_feed_links WHERE user_id = $1 AND id = $2`, [dataId, linkId]);
  if (!link) throw new LedgerError(404, "not_found", "Bank connection not found");
  const won = await query<{ id: string }>(`UPDATE bank_feed_links SET status = 'disconnected', token_enc = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status <> 'disconnected' RETURNING id`, [dataId, linkId]);
  if (!won[0]) throw new LedgerError(409, "already_disconnected", "This bank is already disconnected");
  await query(`UPDATE bank_feed_accounts SET status = 'disconnected', active_key = NULL, lease_until = NULL, updated_at = NOW() WHERE user_id = $1 AND link_id = $2`, [dataId, linkId]);
  const token = decryptSecret(link.token_enc);
  if (token) await PROVIDERS.get(link.provider)?.revoke(token).catch((err: unknown) => console.warn("[bank-feeds] revoke failed:", err instanceof Error ? redactSecrets(err.message, [token]) : "error"));
  await emitEvent(dataId, { type: "bank_feed.disconnected", entity: "bank_feed", entityId: linkId, data: { institution: link.institution_name } });
}

export interface SyncOutcome {
  status: "synced" | "busy" | "reauth" | "failed" | "inactive";
  inserted: number;
  duplicates: number;
  matched: number;
  statement_ids: string[];
  error?: string;
}

const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Feed statement of one account and month; a reconciled one is closed, so later lines open the next part. */
async function monthStatement(dataId: string, feed: AccRow, label: string, month: string): Promise<string> {
  for (let part = 0; part < 12; part++) {
    const id = `bf_${createHash("sha256").update(`${dataId}|${feed.id}|${feed.account_id}|${month}|${part}`).digest("hex").slice(0, 40)}`;
    const rows = await query<{ reconciled_at: string | Date | null }>(
      `INSERT INTO bank_statements (id, user_id, account_id, filename, currency, feed_account_id, feed_month) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET filename = bank_statements.filename RETURNING reconciled_at`,
      [id, dataId, feed.account_id, `${label}, ${month}${part ? ` (${part + 1})` : ""}`, feed.currency, feed.id, month]
    );
    if (!rows[0]?.reconciled_at) return id;
  }
  throw new LedgerError(409, "statement_closed", "Too many reconciled statements for one month");
}

async function storeTransactions(dataId: string, feed: AccRow, label: string, txs: FeedTransaction[], touched: Set<string>): Promise<{ inserted: number; duplicates: number }> {
  let inserted = 0;
  let duplicates = 0;
  const accountId = feed.account_id as string;
  const good = txs.filter((t) => !t.pending && isYmd(t.posted_at) && Number.isSafeInteger(t.amount_minor) && t.amount_minor !== 0 && t.external_id);
  const hashes = new Map(good.map((t) => [t.external_id, lineHash(accountId, `feed:${t.external_id}`)]));
  const have = new Set(good.length ? (await query<{ hash: string }>(`SELECT CASE WHEN feed_hash = ANY($3::text[]) THEN feed_hash ELSE hash END AS hash FROM bank_lines WHERE user_id = $1 AND account_id = $2 AND (hash = ANY($3::text[]) OR feed_hash = ANY($3::text[]))`, [dataId, accountId, [...hashes.values()]])).map((r) => r.hash) : []);
  const fresh = good.filter((t) => !have.has(hashes.get(t.external_id) as string));
  duplicates += good.length - fresh.length;
  if (fresh.length === 0) return { inserted, duplicates };
  // Lines that came from a CSV for the same days: each can absorb one feed line, once (`feed_hash` remembers which).
  const days = [...new Set(fresh.map((t) => t.posted_at))];
  const manual = await query<{ id: string; posted_at: string | Date; amount_minor: string; description: string | null }>(
    `SELECT l.id, l.posted_at, l.amount_minor, l.description FROM bank_lines l JOIN bank_statements s ON s.id = l.statement_id AND s.user_id = l.user_id
      WHERE l.user_id = $1 AND l.account_id = $2 AND s.feed_account_id IS NULL AND l.feed_hash IS NULL AND l.posted_at = ANY($3::date[]) LIMIT 5000`,
    [dataId, accountId, days]
  );
  const pool = new Map<string, string[]>();
  const key = (d: string, a: number, t: string | null) => `${d}|${a}|${norm(t)}`;
  for (const m of manual) {
    const k = key(toYmd(m.posted_at), Number(m.amount_minor), m.description);
    pool.set(k, [...(pool.get(k) ?? []), m.id]);
  }
  for (const t of fresh) {
    const k = key(t.posted_at, t.amount_minor, t.description);
    const manualId = pool.get(k)?.shift();
    if (manualId && (await withRetry(() => query(`UPDATE bank_lines SET feed_hash = $3 WHERE user_id = $1 AND id = $2 AND feed_hash IS NULL RETURNING id`, [dataId, manualId, hashes.get(t.external_id)]))).length > 0) {
      duplicates += 1;
      continue;
    }
    const statementId = await monthStatement(dataId, feed, label, t.posted_at.slice(0, 7));
    const rows = await withRetry(() =>
      query<{ id: string }>(
        `INSERT INTO bank_lines (id, user_id, statement_id, account_id, posted_at, description, amount_minor, reference, hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (user_id, account_id, hash) DO NOTHING RETURNING id`,
        [randomUUID(), dataId, statementId, accountId, t.posted_at, t.description.slice(0, 500) || null, t.amount_minor, t.reference?.slice(0, 120) ?? null, hashes.get(t.external_id)]
      )
    );
    if (rows.length > 0) {
      inserted += 1;
      touched.add(statementId);
    } else duplicates += 1;
  }
  return { inserted, duplicates };
}

/** Fetch what is new for one feed account. Claims the account first; a second caller gets `busy`. */
export async function syncFeedAccount(dataId: string, id: string, opts: { actor?: string | null } = {}): Promise<SyncOutcome> {
  const out: SyncOutcome = { status: "synced", inserted: 0, duplicates: 0, matched: 0, statement_ids: [] };
  const claimed = await withRetry(() =>
    query<AccRow>(
      `UPDATE bank_feed_accounts f SET lease_until = $3, updated_at = NOW() WHERE f.user_id = $1 AND f.id = $2 AND f.status = 'active' AND f.account_id IS NOT NULL AND (f.lease_until IS NULL OR f.lease_until < NOW()) RETURNING ${ACC_COLS}`,
      [dataId, id, new Date(Date.now() + LEASE_MS).toISOString()]
    )
  );
  const feed = claimed[0];
  if (!feed) {
    const cur = await getFeedAccount(dataId, id);
    return { ...out, status: cur.status === "active" ? "busy" : "inactive" };
  }
  const touched = new Set<string>();
  let token: string | null = null;
  try {
    const link = await queryOne<LinkRow>(`SELECT ${LINK_COLS} FROM bank_feed_links WHERE user_id = $1 AND id = $2 AND status <> 'disconnected'`, [dataId, feed.link_id]);
    token = decryptSecret(link?.token_enc);
    if (!link || !token) throw new FeedError("reauth", "The bank connection has ended. Connect it again.");
    const p = provider(link.provider);
    const label = `${link.institution_name}${feed.mask ? ` ••${feed.mask}` : ""}`;
    const today = toYmd(new Date());
    let cursor = feed.cursor;
    let balance: number | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await p.transactions(token, { external_id: feed.external_id, currency: feed.currency, cursor, start_date: feed.start_date ?? addDaysYmd(today, -30), today });
      const stored = await storeTransactions(dataId, feed, label, r.transactions, touched);
      out.inserted += stored.inserted;
      out.duplicates += stored.duplicates;
      if (r.removed?.length) {
        // Withdrawn by the bank: never deleted, and never touched once matched or reconciled.
        await query(`UPDATE bank_lines SET match_status = 'excluded' WHERE user_id = $1 AND account_id = $2 AND hash = ANY($3::text[]) AND match_status = 'unmatched' AND locked = FALSE`, [dataId, feed.account_id, r.removed.slice(0, 500).map((x) => lineHash(feed.account_id as string, `feed:${x}`))]);
      }
      if (typeof r.balance_minor === "number") balance = r.balance_minor;
      cursor = r.cursor;
      // The cursor moves only after its lines are stored, so a crash repeats a page instead of losing it.
      await query(`UPDATE bank_feed_accounts SET cursor = $3 WHERE user_id = $1 AND id = $2 AND account_id = $4`, [dataId, id, cursor, feed.account_id]);
      if (!r.has_more) break;
    }
    out.statement_ids = [...touched];
    if (balance !== null && touched.size > 0) {
      const newest = await queryOne<{ id: string }>(`SELECT id FROM bank_statements WHERE user_id = $1 AND feed_account_id = $2 AND reconciled_at IS NULL ORDER BY feed_month DESC LIMIT 1`, [dataId, id]);
      if (newest) await query(`UPDATE bank_statements SET closing_minor = $3 WHERE user_id = $1 AND id = $2 AND reconciled_at IS NULL`, [dataId, newest.id, balance]);
    }
    if (feed.auto_match) for (const s of touched) out.matched += (await autoMatch(dataId, s, opts.actor ?? null)).matched;
    await query(`UPDATE bank_feed_accounts SET lease_until = NULL, last_synced_at = NOW(), last_error = NULL, failures = 0, next_sync_at = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, new Date(Date.now() + SYNC_EVERY_MS).toISOString()]);
    await query(`UPDATE bank_feed_links SET status = 'active', last_error = NULL, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'reauth'`, [dataId, feed.link_id]);
    if (out.inserted > 0) await emitEvent(dataId, { type: "bank_feed.synced", entity: "bank_feed_account", entityId: id, data: { inserted: out.inserted, matched: out.matched } });
    return out;
  } catch (err) {
    const reauth = err instanceof FeedError && err.code === "reauth";
    const message = redactSecrets(err instanceof FeedError || err instanceof LedgerError ? err.message : "The bank could not be reached. It will be tried again.", [token]);
    if (!(err instanceof FeedError) && !(err instanceof LedgerError)) console.error("[bank-feeds] sync failed:", err instanceof Error ? redactSecrets(err.message, [token]) : "error");
    // Back off: 30 min, 1 h, 2 h … up to a day.
    const wait = Math.min(24 * 3_600_000, 30 * 60_000 * 2 ** Math.min(feed.failures, 6));
    await query(`UPDATE bank_feed_accounts SET lease_until = NULL, failures = failures + 1, last_error = $3, next_sync_at = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, message.slice(0, 300), new Date(Date.now() + wait).toISOString()]);
    if (reauth) await query(`UPDATE bank_feed_links SET status = 'reauth', last_error = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'active'`, [dataId, feed.link_id, message.slice(0, 300)]);
    if (feed.failures === 0) await emitEvent(dataId, { type: "bank_feed.failed", entity: "bank_feed_account", entityId: id, data: { reason: reauth ? "reauth" : "unavailable" } });
    return { ...out, status: reauth ? "reauth" : "failed", statement_ids: [...touched], error: message };
  }
}

/** Cron: sync feeds that are due, oldest first. Bounded per call. */
export async function syncDueBankFeeds(limit = 20): Promise<{ scanned: number; inserted: number; failed: number }> {
  const due = await query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM bank_feed_accounts WHERE status = 'active' AND account_id IS NOT NULL AND (next_sync_at IS NULL OR next_sync_at <= NOW()) AND (lease_until IS NULL OR lease_until < NOW()) ORDER BY next_sync_at ASC NULLS FIRST LIMIT $1`,
    [Math.min(Math.max(limit, 1), 100)]
  );
  const out = { scanned: due.length, inserted: 0, failed: 0 };
  for (const d of due) {
    const r = await syncFeedAccount(d.user_id, d.id).catch((err: unknown) => {
      console.error("[bank-feeds] sync crashed:", err instanceof Error ? err.message : err);
      return null;
    });
    if (!r || r.status === "failed" || r.status === "reauth") out.failed += 1;
    else out.inserted += r.inserted;
  }
  return out;
}

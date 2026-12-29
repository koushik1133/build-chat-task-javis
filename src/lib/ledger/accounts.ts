import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { getMessages } from "@/lib/i18n";
import { isCurrencyCode } from "@/lib/i18n/format";
import { CurrencySchema } from "@/lib/money/items";
import { getBillingSettings } from "@/lib/money/settings";
import { loadOrgSettings } from "@/lib/org-settings";
import { getTaxProfile } from "@/lib/tax-compliance/store";
import { defaultChart } from "./chart";
import {
  ACCOUNT_KEYS, ACCOUNT_SUBTYPES, ACCOUNT_TYPES, LedgerError, toYmd,
  type AccountKey, type AccountSubtype, type AccountType, type LedgerAccount, type LedgerSettings,
} from "./types";
import { CalendarDate } from "@/lib/validation/calendar-date";

/** Chart of accounts + the per-org bookkeeping switch (`ledger_settings`). */

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

/* ─── settings ─────────────────────────────────────────────────────────── */

interface SettingsRow { enabled: boolean; base_currency: string; start_date: string | Date | null; enabled_at: string | Date | null }

export async function getLedgerSettings(dataId: string): Promise<LedgerSettings> {
  const row = await queryOne<SettingsRow>(`SELECT enabled, base_currency, start_date, enabled_at FROM ledger_settings WHERE user_id = $1`, [dataId]);
  if (!row) return { enabled: false, base_currency: await defaultBaseCurrency(dataId), start_date: null, enabled_at: null };
  return { enabled: Boolean(row.enabled), base_currency: row.base_currency, start_date: row.start_date ? toYmd(row.start_date) : null, enabled_at: iso(row.enabled_at) };
}

async function defaultBaseCurrency(dataId: string): Promise<string> {
  const billing = await getBillingSettings(dataId).catch(() => null);
  if (billing?.reporting_currency) return billing.reporting_currency;
  const org = await loadOrgSettings(dataId).catch(() => null);
  return org?.currency && isCurrencyCode(org.currency) ? org.currency.toUpperCase() : "USD";
}

export const EnableSchema = z
  .object({
    enabled: z.boolean().default(true),
    base_currency: CurrencySchema.optional(),
    /** Post sources dated on/after this day (default: today). Earlier history comes in through the backfill. */
    start_date: CalendarDate.optional(),
  })
  .strict();
export type EnableInput = z.infer<typeof EnableSchema>;

/**
 * Turn bookkeeping on (seeds the chart) or off. The base currency is fixed
 * once entries exist: changing it would silently restate every base amount.
 */
export async function setBookkeeping(dataId: string, input: EnableInput, actorId?: string | null): Promise<LedgerSettings> {
  const cur = await getLedgerSettings(dataId);
  if (!input.enabled) {
    await query(`UPDATE ledger_settings SET enabled = FALSE, updated_at = NOW() WHERE user_id = $1`, [dataId]);
    return { ...cur, enabled: false };
  }
  let base = (input.base_currency ?? cur.base_currency).toUpperCase();
  if (base !== cur.base_currency) {
    const any = await queryOne<{ id: string }>(`SELECT id FROM journal_entries WHERE user_id = $1 LIMIT 1`, [dataId]);
    if (any) base = cur.base_currency;
  }
  const start = input.start_date ?? cur.start_date ?? toYmd(new Date());
  await query(
    `INSERT INTO ledger_settings (user_id, enabled, base_currency, start_date, enabled_at, enabled_by, updated_at)
     VALUES ($1, TRUE, $2, $3, NOW(), $4, NOW())
     ON CONFLICT (user_id) DO UPDATE SET enabled = TRUE, base_currency = $2, start_date = $3,
       enabled_at = COALESCE(ledger_settings.enabled_at, NOW()), enabled_by = COALESCE(ledger_settings.enabled_by, $4), updated_at = NOW()`,
    [dataId, base, start, actorId ?? null]
  );
  await ensureAccounts(dataId);
  return getLedgerSettings(dataId);
}

/* ─── accounts ─────────────────────────────────────────────────────────── */

interface AccountRow {
  id: string; code: string; name: string; type: string; subtype: string; currency: string | null; is_system: boolean; system_key: string | null;
  archived_at: string | Date | null; created_at: string | Date;
}
const COLS = `id, code, name, type, subtype, currency, is_system, system_key, archived_at, created_at`;

function toAccount(r: AccountRow): LedgerAccount {
  return {
    id: r.id, code: r.code, name: r.name,
    type: (ACCOUNT_TYPES as readonly string[]).includes(r.type) ? (r.type as AccountType) : "asset",
    subtype: (ACCOUNT_SUBTYPES as readonly string[]).includes(r.subtype) ? (r.subtype as AccountSubtype) : "other",
    currency: r.currency, is_system: Boolean(r.is_system),
    system_key: r.system_key && (ACCOUNT_KEYS as readonly string[]).includes(r.system_key) ? (r.system_key as AccountKey) : null,
    archived_at: iso(r.archived_at), created_at: iso(r.created_at) ?? "",
  };
}

/** Seed any missing system account (idempotent; safe to call on every post). Returns how many were created. */
export async function ensureAccounts(dataId: string): Promise<number> {
  const existing = await query<{ system_key: string | null; code: string }>(`SELECT system_key, code FROM ledger_accounts WHERE user_id = $1`, [dataId]);
  const haveKeys = new Set(existing.map((r) => r.system_key).filter(Boolean));
  const haveCodes = new Set(existing.map((r) => r.code));
  const profile = await getTaxProfile(dataId).catch(() => null);
  const chart = defaultChart(profile?.regime ?? null).filter((a) => !haveKeys.has(a.key));
  if (chart.length === 0) return 0;
  const org = await loadOrgSettings(dataId).catch(() => null);
  const messages = getMessages(org?.locale ?? "en");
  let created = 0;
  for (const a of chart) {
    // A custom account may already use the default code: fall back to a suffixed code instead of failing the seed.
    let code = a.code;
    for (let i = 1; haveCodes.has(code) && i < 50; i++) code = `${a.code}-${i}`;
    const rows = await query<{ id: string }>(
      `INSERT INTO ledger_accounts (id, user_id, code, name, type, subtype, is_system, system_key)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7) ON CONFLICT (user_id, code) DO NOTHING RETURNING id`,
      [randomUUID(), dataId, code, messages[a.nameKey] ?? a.key, a.type, a.subtype, a.key]
    );
    haveCodes.add(code);
    created += rows.length;
  }
  return created;
}

export async function listAccounts(dataId: string, opts: { includeArchived?: boolean } = {}): Promise<LedgerAccount[]> {
  const rows = await query<AccountRow>(
    `SELECT ${COLS} FROM ledger_accounts WHERE user_id = $1 ${opts.includeArchived ? "" : "AND archived_at IS NULL"} ORDER BY code ASC, id ASC LIMIT 1000`,
    [dataId]
  );
  return rows.map(toAccount);
}

export async function getAccount(dataId: string, id: string): Promise<LedgerAccount | null> {
  const r = await queryOne<AccountRow>(`SELECT ${COLS} FROM ledger_accounts WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return r ? toAccount(r) : null;
}

/** Find by id or exact code. */
export async function findAccount(dataId: string, idOrCode: string): Promise<LedgerAccount | null> {
  const r = await queryOne<AccountRow>(`SELECT ${COLS} FROM ledger_accounts WHERE user_id = $1 AND (id = $2 OR code = $2) ORDER BY archived_at NULLS FIRST LIMIT 1`, [dataId, idOrCode]);
  return r ? toAccount(r) : null;
}

/** Role → account id for the posting rules; seeds missing system accounts first. */
export async function accountKeyMap(dataId: string): Promise<Map<AccountKey, string>> {
  const load = async () => {
    const rows = await query<{ id: string; system_key: string }>(`SELECT id, system_key FROM ledger_accounts WHERE user_id = $1 AND system_key IS NOT NULL`, [dataId]);
    return new Map(rows.map((r) => [r.system_key as AccountKey, r.id]));
  };
  let map = await load();
  if (ACCOUNT_KEYS.some((k) => !map.has(k))) {
    await ensureAccounts(dataId);
    map = await load();
  }
  return map;
}

export const AccountInputSchema = z
  .object({
    code: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9][A-Za-z0-9.\-]*$/, "Use letters, digits, dots or dashes"),
    name: z.string().trim().min(1).max(120),
    type: z.enum(ACCOUNT_TYPES),
    subtype: z.enum(ACCOUNT_SUBTYPES).default("other"),
    currency: CurrencySchema.nullable().optional(),
  })
  .strict();
export type AccountInput = z.infer<typeof AccountInputSchema>;

export const AccountPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    code: AccountInputSchema.shape.code.optional(),
    archived: z.boolean().optional(),
  })
  .strict();
export type AccountPatch = z.infer<typeof AccountPatchSchema>;

const SUBTYPE_TYPE: Partial<Record<AccountSubtype, AccountType>> = {
  bank: "asset", receivable: "asset", inventory: "asset", tax_receivable: "asset",
  payable: "liability", tax_payable: "liability", deferred_revenue: "liability", gift_card_liability: "liability", loyalty_liability: "liability",
  revenue: "income", cogs: "expense", retained_earnings: "equity",
};

export async function createAccount(dataId: string, input: AccountInput): Promise<LedgerAccount> {
  const must = SUBTYPE_TYPE[input.subtype];
  if (must && must !== input.type) throw new LedgerError(400, "invalid_subtype", `A ${input.subtype.replace(/_/g, " ")} account must be of type ${must}`);
  const id = randomUUID();
  const rows = await query<{ id: string }>(
    `INSERT INTO ledger_accounts (id, user_id, code, name, type, subtype, currency, is_system)
     VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE) ON CONFLICT (user_id, code) DO NOTHING RETURNING id`,
    [id, dataId, input.code, input.name, input.type, input.subtype, input.currency ?? null]
  );
  if (rows.length === 0) throw new LedgerError(409, "duplicate_code", `Account code ${input.code} is already in use`);
  const out = await getAccount(dataId, id);
  if (!out) throw new Error("Account not found");
  return out;
}

export async function updateAccount(dataId: string, id: string, patch: AccountPatch): Promise<LedgerAccount> {
  const acc = await getAccount(dataId, id);
  if (!acc) throw new Error("Account not found");
  if (patch.archived === true && acc.is_system) throw new LedgerError(409, "system_account", "System accounts are used by automatic postings and cannot be archived");
  if (patch.archived === true) {
    const bal = await queryOne<{ bal: string | null }>(
      `SELECT SUM(l.base_debit_minor - l.base_credit_minor) AS bal FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE l.user_id = $1 AND l.account_id = $2 AND e.status IN ('posted', 'reversed')`,
      [dataId, id]
    );
    if (Number(bal?.bal ?? 0) !== 0) throw new LedgerError(409, "account_has_balance", "Only accounts with a zero balance can be archived");
  }
  if (patch.code && patch.code !== acc.code) {
    const clash = await queryOne<{ id: string }>(`SELECT id FROM ledger_accounts WHERE user_id = $1 AND code = $2 AND id <> $3`, [dataId, patch.code, id]);
    if (clash) throw new LedgerError(409, "duplicate_code", `Account code ${patch.code} is already in use`);
  }
  await query(
    `UPDATE ledger_accounts SET name = $3, code = $4, archived_at = CASE WHEN $5::boolean IS NULL THEN archived_at WHEN $5::boolean THEN COALESCE(archived_at, NOW()) ELSE NULL END
      WHERE user_id = $1 AND id = $2`,
    [dataId, id, patch.name ?? acc.name, patch.code ?? acc.code, patch.archived ?? null]
  );
  const out = await getAccount(dataId, id);
  if (!out) throw new Error("Account not found");
  return out;
}

export interface AccountWithBalance extends LedgerAccount {
  /** Base currency, debit − credit. */
  balance_minor: number;
}

export async function accountsWithBalances(dataId: string, opts: { asOf?: string | null; includeArchived?: boolean } = {}): Promise<AccountWithBalance[]> {
  const [accounts, sums] = await Promise.all([
    listAccounts(dataId, { includeArchived: opts.includeArchived }),
    query<{ account_id: string; bal: string }>(
      `SELECT l.account_id, SUM(l.base_debit_minor - l.base_credit_minor) AS bal FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE l.user_id = $1 AND e.user_id = $1 AND e.status IN ('posted', 'reversed') AND ($2::date IS NULL OR e.entry_date <= $2::date)
        GROUP BY l.account_id`,
      [dataId, opts.asOf ?? null]
    ),
  ]);
  const by = new Map(sums.map((s) => [s.account_id, Number(s.bal)]));
  return accounts.map((a) => ({ ...a, balance_minor: by.get(a.id) ?? 0 }));
}

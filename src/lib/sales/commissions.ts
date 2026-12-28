import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { orgTimezone } from "@/lib/calendar/booking";
import { SalesError } from "./errors";
import { orgIdsBelong } from "./refs";
import {
  BASES,
  entryAmounts,
  PLAN_KINDS,
  TIER_PERIODS,
  TierSchema,
  type CommissionPlanDTO,
  type CommissionPlanInput,
  type EntryForCalc,
  type PlanForCalc,
  type StatementDTO,
  type StatementLine,
  type Tier,
} from "./types";
import { creditedSql } from "@/lib/money/credits";

/**
 * Sales commissions on paid invoices.
 *
 *   accrue      a paid invoice that belongs to a deal earns one entry per plan for the credited person;
 *               a refund adds a negative entry for the refunded share
 *   statement   worked out live per person, month and currency from entries not yet approved
 *   approve     freezes the amounts (one transaction, every entry claimed once)
 *   paid        conditional update; the books post the accrual and the payment once each
 */

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/* ---------- plans ---------- */

interface PlanRow {
  id: string;
  name: string;
  kind: string;
  basis: string;
  rate_bp: number;
  tiers: string;
  tier_period: string;
  currency: string | null;
  active: boolean;
  created_at: string | Date;
}
const PLAN_COLS = "id, name, kind, basis, rate_bp, tiers, tier_period, currency, active, created_at";
const pick = <T extends string>(list: readonly T[], v: string, dflt: T): T => ((list as readonly string[]).includes(v) ? (v as T) : dflt);

function parseTiers(raw: string): Tier[] {
  try {
    const r = TierSchema.array().safeParse(JSON.parse(raw));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}

export async function listPlans(dataId: string): Promise<CommissionPlanDTO[]> {
  const [plans, people] = await Promise.all([
    query<PlanRow>(`SELECT ${PLAN_COLS} FROM sales_commission_plans WHERE user_id = $1 ORDER BY active DESC, created_at ASC LIMIT 200`, [dataId]),
    query<{ id: string; plan_id: string; member_user_id: string; starts_on: string; ends_on: string | null }>(`SELECT id, plan_id, member_user_id, starts_on::text AS starts_on, ends_on::text AS ends_on FROM sales_commission_assignments WHERE user_id = $1 ORDER BY starts_on ASC LIMIT 2000`, [dataId]),
  ]);
  return plans.map((p) => ({
    id: p.id,
    name: p.name,
    kind: pick(PLAN_KINDS, p.kind, "percent"),
    basis: pick(BASES, p.basis, "net"),
    rate_bp: Number(p.rate_bp),
    tiers: parseTiers(p.tiers),
    tier_period: pick(TIER_PERIODS, p.tier_period, "month"),
    currency: p.currency,
    active: Boolean(p.active),
    members: people.filter((m) => m.plan_id === p.id).map(({ id, member_user_id, starts_on, ends_on }) => ({ id, member_user_id, starts_on, ends_on })),
    created_at: new Date(p.created_at).toISOString(),
  }));
}

async function requirePlan(dataId: string, id: string): Promise<CommissionPlanDTO> {
  const p = (await listPlans(dataId)).find((x) => x.id === id);
  if (!p) throw new SalesError(404, "Commission plan not found");
  return p;
}

export async function createPlan(dataId: string, input: CommissionPlanInput): Promise<CommissionPlanDTO> {
  const id = randomUUID();
  await query(
    `INSERT INTO sales_commission_plans (id, user_id, name, kind, basis, rate_bp, tiers, tier_period, currency) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, dataId, input.name, input.kind, input.basis, input.rate_bp, JSON.stringify(input.tiers), input.tier_period, input.currency]
  );
  return requirePlan(dataId, id);
}

/** A plan's terms are fixed once someone has earned on it; rename or stop it instead, and start a new one. */
export async function updatePlan(dataId: string, id: string, patch: { terms?: CommissionPlanInput; name?: string; active?: boolean }): Promise<CommissionPlanDTO> {
  const cur = await requirePlan(dataId, id);
  if (patch.terms) {
    const t = patch.terms;
    // Checked in the same statement that writes the terms.
    const row = await withRetry(() =>
      queryOne<{ id: string }>(
        `UPDATE sales_commission_plans SET name = $3, kind = $4, basis = $5, rate_bp = $6, tiers = $7, tier_period = $8, currency = $9, updated_at = NOW()
          WHERE user_id = $1 AND id = $2 AND NOT EXISTS (SELECT 1 FROM sales_commission_entries e WHERE e.user_id = $1 AND e.plan_id = $2) RETURNING id`,
        [dataId, id, t.name, t.kind, t.basis, t.rate_bp, JSON.stringify(t.tiers), t.tier_period, t.currency]
      )
    );
    if (!row) throw new SalesError(409, "Commission was already earned on this plan. Stop it and create a new one to change the terms.");
  }
  if (patch.name !== undefined || patch.active !== undefined) await query(`UPDATE sales_commission_plans SET name = $3, active = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id, patch.name ?? patch.terms?.name ?? cur.name, patch.active ?? cur.active]);
  return requirePlan(dataId, id);
}

export async function assignPlan(dataId: string, planId: string, a: { member_user_id: string; starts_on: string; ends_on: string | null }): Promise<CommissionPlanDTO> {
  await requirePlan(dataId, planId);
  const problem = await orgIdsBelong(dataId, { memberId: a.member_user_id });
  if (problem) throw new SalesError(400, problem);
  await query(
    `INSERT INTO sales_commission_assignments (id, user_id, plan_id, member_user_id, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (plan_id, member_user_id) DO UPDATE SET starts_on = EXCLUDED.starts_on, ends_on = EXCLUDED.ends_on`,
    [randomUUID(), dataId, planId, a.member_user_id, a.starts_on, a.ends_on]
  );
  return requirePlan(dataId, planId);
}

export async function unassignPlan(dataId: string, planId: string, assignmentId: string): Promise<CommissionPlanDTO> {
  const row = await queryOne<{ id: string }>(`DELETE FROM sales_commission_assignments WHERE user_id = $1 AND plan_id = $2 AND id = $3 RETURNING id`, [dataId, planId, assignmentId]);
  if (!row) throw new SalesError(404, "Assignment not found");
  return requirePlan(dataId, planId);
}

/* ---------- accrual ---------- */

export interface AccrueResult {
  earned: number;
  clawed: number;
}

/** Work out what paid and refunded invoices add for one org. Every step only fills in what is missing, so it can be repeated. */
export async function accrueOrg(dataId: string, limit = 200): Promise<AccrueResult> {
  const cap = Math.min(Math.max(limit, 1), 500);
  const out: AccrueResult = { earned: 0, clawed: 0 };
  const tz = await orgTimezone(dataId);
  // 1. Invoices raised from a deal's quote belong to that deal (an explicit link wins).
  const fromQuotes = await query<{ id: string; deal_id: string }>(
    `SELECT i.id, l.deal_id FROM invoices i JOIN sales_deal_links l ON l.user_id = i.user_id AND l.kind = 'quote' AND l.ref_id = i.quote_id
      WHERE i.user_id = $1 AND i.status = 'paid' AND NOT EXISTS (SELECT 1 FROM sales_deal_links x WHERE x.user_id = i.user_id AND x.kind = 'invoice' AND x.ref_id = i.id) ORDER BY i.paid_at ASC LIMIT $2`,
    [dataId, cap]
  );
  for (const r of fromQuotes) await query(`INSERT INTO sales_deal_links (id, user_id, deal_id, kind, ref_id) VALUES ($1, $2, $3, 'invoice', $4) ON CONFLICT (user_id, kind, ref_id) DO NOTHING`, [randomUUID(), dataId, r.deal_id, r.id]);
  // 2. The credited person is fixed the first time, so a later change of owner never pays a sale twice.
  const credit = await query<{ id: string; owner_user_id: string }>(
    `SELECT l.id, d.owner_user_id FROM sales_deal_links l JOIN invoices i ON i.id = l.ref_id AND i.user_id = l.user_id AND i.status = 'paid'
       JOIN sales_deals d ON d.id = l.deal_id AND d.user_id = l.user_id
      WHERE l.user_id = $1 AND l.kind = 'invoice' AND l.credited_user_id IS NULL AND d.owner_user_id IS NOT NULL LIMIT $2`,
    [dataId, cap]
  );
  for (const r of credit) await withRetry(() => query(`UPDATE sales_deal_links SET credited_user_id = $2 WHERE id = $1 AND credited_user_id IS NULL`, [r.id, r.owner_user_id]));
  // 3. One entry per (invoice, plan).
  const due = await query<{ invoice_id: string; deal_id: string; member: string; plan_id: string; basis: string; subtotal_minor: string; total_minor: string; currency: string; paid_at: string | Date; period_key: string }>(
    `SELECT i.id AS invoice_id, l.deal_id, l.credited_user_id AS member, p.id AS plan_id, p.basis, i.subtotal_minor, i.total_minor, i.currency, i.paid_at, to_char(i.paid_at AT TIME ZONE $3, 'YYYY-MM') AS period_key
       FROM sales_deal_links l
       JOIN invoices i ON i.id = l.ref_id AND i.user_id = l.user_id AND i.status = 'paid' AND i.paid_at IS NOT NULL
       JOIN sales_commission_assignments a ON a.user_id = l.user_id AND a.member_user_id = l.credited_user_id
        AND a.starts_on <= (i.paid_at AT TIME ZONE $3)::date AND (a.ends_on IS NULL OR a.ends_on >= (i.paid_at AT TIME ZONE $3)::date)
       JOIN sales_commission_plans p ON p.id = a.plan_id AND p.user_id = l.user_id AND p.active = TRUE AND (p.currency IS NULL OR p.currency = i.currency)
      WHERE l.user_id = $1 AND l.kind = 'invoice'
        AND NOT EXISTS (SELECT 1 FROM sales_commission_entries e WHERE e.user_id = l.user_id AND e.kind = 'earn' AND e.invoice_id = i.id AND e.plan_id = p.id)
      ORDER BY i.paid_at ASC LIMIT $2`,
    [dataId, cap, tz]
  );
  for (const r of due) {
    const base = Math.max(0, Number(r.basis === "gross" ? r.total_minor : r.subtotal_minor));
    const ins = await queryOne<{ id: string }>(
      `INSERT INTO sales_commission_entries (id, user_id, source_key, kind, plan_id, member_user_id, invoice_id, deal_id, base_minor, currency, period_key, earned_at)
       VALUES ($1, $2, $3, 'earn', $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (user_id, source_key) DO NOTHING RETURNING id`,
      [randomUUID(), dataId, `earn:${r.invoice_id}:${r.plan_id}`, r.plan_id, r.member, r.invoice_id, r.deal_id, base, r.currency, r.period_key, new Date(r.paid_at).toISOString()]
    );
    if (ins) out.earned++;
  }
  // 4. Refunds and credit notes take back their share, also a credit note from before the invoice was paid. A refund is
  //    claimed on the payment before the provider answers and released if it refuses, so only refunds that have settled
  //    for a few minutes count. Money that came in twice and went back once takes nothing: the sale is still paid in
  //    full. A credit note and the refund that pays it out are one loss, not two.
  const refunded = await query<{ id: string; plan_id: string; member_user_id: string; invoice_id: string; deal_id: string | null; base_minor: string; currency: string; total_minor: string; lost: string; at: string | Date | null; clawed: string; n: string; now_key: string }>(
    `SELECT e.id, e.plan_id, e.member_user_id, e.invoice_id, e.deal_id, e.base_minor, e.currency, r.total AS total_minor, r.lost, GREATEST(r.at, e.earned_at) AS at,
            COALESCE((SELECT SUM(-c.base_minor) FROM sales_commission_entries c WHERE c.user_id = e.user_id AND c.kind = 'clawback' AND c.ref_entry_id = e.id), 0) AS clawed,
            (SELECT COUNT(*) FROM sales_commission_entries c WHERE c.user_id = e.user_id AND c.kind = 'clawback' AND c.ref_entry_id = e.id) AS n,
            to_char(COALESCE(GREATEST(r.at, e.earned_at), NOW()) AT TIME ZONE $3, 'YYYY-MM') AS now_key
       FROM sales_commission_entries e
       JOIN (SELECT x.invoice_id, x.total, GREATEST(x.refunded_at, x.credited_at) AS at,
                    LEAST(x.total, GREATEST(x.credited, LEAST(x.refunded + x.credited, GREATEST(0, x.total - x.kept)))) AS lost FROM (
              SELECT j.id AS invoice_id, j.total_minor AS total, ${creditedSql("j")} AS credited, q.kept, q.refunded, q.refunded_at,
                     (SELECT MAX(n.issued_at) FROM credit_notes n WHERE n.invoice_id = j.id AND n.user_id = j.user_id AND n.status <> 'draft') AS credited_at
                FROM invoices j JOIN (
                     SELECT p.invoice_id, SUM(p.amount_minor - COALESCE(p.refunded_minor, 0)) AS kept, MAX(p.refunded_at) AS refunded_at,
                            SUM(CASE WHEN p.refunded_at <= NOW() - INTERVAL '5 minutes' THEN COALESCE(p.refunded_minor, 0) ELSE 0 END) AS refunded
                       FROM invoice_payments p JOIN invoices k ON k.id = p.invoice_id WHERE k.user_id = $1 AND p.status = 'succeeded' GROUP BY p.invoice_id) q ON q.invoice_id = j.id
               WHERE j.user_id = $1 AND j.total_minor > 0) x WHERE x.refunded > 0 OR x.credited > 0) r ON r.invoice_id = e.invoice_id
      WHERE e.user_id = $1 AND e.kind = 'earn' AND e.base_minor > 0
        AND ROUND(e.base_minor::numeric * r.lost / r.total) > COALESCE((SELECT SUM(-c.base_minor) FROM sales_commission_entries c WHERE c.user_id = e.user_id AND c.kind = 'clawback' AND c.ref_entry_id = e.id), 0)
      LIMIT $2`,
    [dataId, cap, tz]
  );
  for (const r of refunded) {
    const total = Number(r.total_minor);
    const take = Math.round((Number(r.base_minor) * Math.min(Number(r.lost), total)) / total) - Number(r.clawed);
    if (take <= 0) continue;
    // Numbered key: two runs reading the same state write the same key, and only one gets in.
    const ins = await queryOne<{ id: string }>(
      `INSERT INTO sales_commission_entries (id, user_id, source_key, kind, ref_entry_id, plan_id, member_user_id, invoice_id, deal_id, base_minor, currency, period_key, earned_at)
       VALUES ($1, $2, $3, 'clawback', $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (user_id, source_key) DO NOTHING RETURNING id`,
      [randomUUID(), dataId, `claw:${r.invoice_id}:${r.plan_id}:${r.n}`, r.id, r.plan_id, r.member_user_id, r.invoice_id, r.deal_id, -take, r.currency, r.now_key, new Date(r.at ?? Date.now()).toISOString()]
    );
    if (ins) out.clawed++;
  }
  return out;
}

/** Background: every org that pays commission. */
export async function accrueCommissions(limit = 200): Promise<AccrueResult> {
  const orgs = await query<{ user_id: string }>(`SELECT DISTINCT user_id FROM sales_commission_assignments ORDER BY user_id LIMIT 2000`);
  const out: AccrueResult = { earned: 0, clawed: 0 };
  const start = orgs.length ? Math.floor(Math.random() * orgs.length) : 0;
  for (const o of [...orgs.slice(start), ...orgs.slice(0, start)]) {
    const r = await accrueOrg(o.user_id, limit).catch((err: unknown) => {
      console.error(`[sales] commission accrual for ${o.user_id} failed:`, err);
      return { earned: 0, clawed: 0 };
    });
    out.earned += r.earned;
    out.clawed += r.clawed;
    if (out.earned + out.clawed >= limit) break;
  }
  return out;
}

/* ---------- statements ---------- */

interface EntryRow {
  id: string;
  kind: "earn" | "clawback";
  ref_entry_id: string | null;
  plan_id: string;
  member_user_id: string;
  invoice_id: string;
  deal_id: string | null;
  base_minor: string;
  currency: string;
  period_key: string;
  amount_minor: string | null;
  statement_id: string | null;
  earned_at: string | Date;
}

interface StatementRow {
  id: string;
  member_user_id: string;
  period_key: string;
  currency: string;
  total_minor: string;
  entry_count: number;
  status: string;
  approved_by: string | null;
  approved_at: string | Date;
  paid_at: string | Date | null;
  payment_ref: string | null;
}
const ST_COLS = "id, member_user_id, period_key, currency, total_minor, entry_count, status, approved_by, approved_at, paid_at, payment_ref";

function toStatement(r: StatementRow): StatementDTO {
  return {
    id: r.id,
    member_user_id: r.member_user_id,
    period_key: r.period_key,
    currency: r.currency,
    total_minor: Number(r.total_minor),
    entry_count: Number(r.entry_count),
    status: r.status === "paid" ? "paid" : "approved",
    approved_at: new Date(r.approved_at).toISOString(),
    approved_by: r.approved_by,
    paid_at: r.paid_at ? new Date(r.paid_at).toISOString() : null,
    payment_ref: r.payment_ref,
  };
}

async function loadEntries(dataId: string, member: string | null): Promise<EntryRow[]> {
  const params: unknown[] = [dataId];
  if (member) params.push(member);
  return query<EntryRow>(
    `SELECT id, kind, ref_entry_id, plan_id, member_user_id, invoice_id, deal_id, base_minor, currency, period_key, amount_minor, statement_id, earned_at FROM sales_commission_entries WHERE user_id = $1${member ? " AND member_user_id = $2" : ""} ORDER BY earned_at ASC, id ASC LIMIT 20000`,
    params
  );
}

async function planMap(dataId: string): Promise<Map<string, PlanForCalc & { name: string }>> {
  return new Map((await listPlans(dataId)).map((p) => [p.id, p]));
}

const toCalc = (e: EntryRow): EntryForCalc => ({ id: e.id, kind: e.kind, ref_entry_id: e.ref_entry_id, plan_id: e.plan_id, base_minor: Number(e.base_minor), period_key: e.period_key, earned_at: new Date(e.earned_at).toISOString(), amount_minor: e.amount_minor === null ? null : Number(e.amount_minor) });

interface OpenStatement extends StatementDTO {
  entries: Array<{ row: EntryRow; amount: number }>;
}

function openStatement(rows: ReadonlyArray<EntryRow>, plans: ReadonlyMap<string, PlanForCalc>, member: string, currency: string, period: string): OpenStatement {
  const mine = rows.filter((e) => e.member_user_id === member && e.currency === currency);
  const amounts = entryAmounts(mine.map(toCalc), plans);
  const open = mine.filter((e) => !e.statement_id && e.period_key <= period).map((row) => ({ row, amount: amounts.get(row.id) ?? 0 }));
  return { id: null, member_user_id: member, period_key: period, currency, total_minor: open.reduce((n, e) => n + e.amount, 0), entry_count: open.length, status: "open", approved_at: null, approved_by: null, paid_at: null, payment_ref: null, entries: open };
}

/** Approved and paid statements, plus what is still open per person and currency at the end of `period`. */
export async function listStatements(dataId: string, opts: { period: string; member?: string | null }): Promise<{ open: StatementDTO[]; closed: StatementDTO[] }> {
  if (!PERIOD_RE.test(opts.period)) throw new SalesError(400, "Use a month like 2026-04");
  const [rows, plans, closed] = await Promise.all([
    loadEntries(dataId, opts.member ?? null),
    planMap(dataId),
    query<StatementRow>(`SELECT ${ST_COLS} FROM sales_commission_statements WHERE user_id = $1${opts.member ? " AND member_user_id = $2" : ""} ORDER BY period_key DESC, approved_at DESC LIMIT 200`, opts.member ? [dataId, opts.member] : [dataId]),
  ]);
  const keys = new Set(rows.filter((e) => !e.statement_id && e.period_key <= opts.period).map((e) => `${e.member_user_id}\u0000${e.currency}`));
  const open = [...keys].map((k) => {
    const [m, c] = k.split("\u0000");
    const { entries, ...dto } = openStatement(rows, plans, m, c, opts.period);
    void entries;
    return dto;
  });
  return { open, closed: closed.map(toStatement) };
}

async function lines(dataId: string, entries: ReadonlyArray<{ row: EntryRow; amount: number }>, plans: ReadonlyMap<string, { name: string }>): Promise<StatementLine[]> {
  const [inv, deals] = await Promise.all([
    query<{ id: string; number: string }>(`SELECT id, number FROM invoices WHERE user_id = $1 AND id = ANY($2)`, [dataId, [...new Set(entries.map((e) => e.row.invoice_id))]]),
    query<{ id: string; title: string }>(`SELECT id, title FROM sales_deals WHERE user_id = $1 AND id = ANY($2)`, [dataId, [...new Set(entries.flatMap((e) => (e.row.deal_id ? [e.row.deal_id] : [])))]]),
  ]);
  const numbers = new Map(inv.map((i) => [i.id, i.number]));
  const titles = new Map(deals.map((d) => [d.id, d.title]));
  return entries.map(({ row, amount }) => ({
    entry_id: row.id,
    kind: row.kind,
    invoice_id: row.invoice_id,
    invoice_number: numbers.get(row.invoice_id) ?? null,
    deal_id: row.deal_id,
    deal_title: row.deal_id ? titles.get(row.deal_id) ?? null : null,
    plan_name: plans.get(row.plan_id)?.name ?? null,
    base_minor: Number(row.base_minor),
    amount_minor: amount,
    earned_at: new Date(row.earned_at).toISOString(),
  }));
}

export async function openStatementDetail(dataId: string, key: { member: string; period: string; currency: string }): Promise<StatementDTO> {
  if (!PERIOD_RE.test(key.period)) throw new SalesError(400, "Use a month like 2026-04");
  const [rows, plans] = await Promise.all([loadEntries(dataId, key.member), planMap(dataId)]);
  const { entries, ...dto } = openStatement(rows, plans, key.member, key.currency, key.period);
  return { ...dto, lines: await lines(dataId, entries, plans) };
}

export async function getStatement(dataId: string, id: string): Promise<StatementDTO> {
  const r = await queryOne<StatementRow>(`SELECT ${ST_COLS} FROM sales_commission_statements WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!r) throw new SalesError(404, "Statement not found");
  const rows = await query<EntryRow>(`SELECT id, kind, ref_entry_id, plan_id, member_user_id, invoice_id, deal_id, base_minor, currency, period_key, amount_minor, statement_id, earned_at FROM sales_commission_entries WHERE user_id = $1 AND statement_id = $2 ORDER BY earned_at ASC, id ASC`, [dataId, id]);
  return { ...toStatement(r), lines: await lines(dataId, rows.map((row) => ({ row, amount: Number(row.amount_minor ?? 0) })), await planMap(dataId)) };
}

export interface ApproveInput {
  member_user_id: string;
  period_key: string;
  currency: string;
  /** What the approver saw; anything else answers 409 so nobody signs off a different amount. */
  expected_total_minor: number;
}

/** Freeze a month for one person. Entries are claimed one by one inside the transaction, so no entry is ever on two statements. */
export async function approveStatement(dataId: string, input: ApproveInput, actor: { userId: string; isOwner: boolean }): Promise<StatementDTO> {
  if (!PERIOD_RE.test(input.period_key)) throw new SalesError(400, "Use a month like 2026-04");
  if (input.period_key > new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 7)) throw new SalesError(400, "That month has not started");
  if (actor.userId === input.member_user_id && !actor.isOwner) throw new SalesError(403, "Someone else has to approve your own commission");
  const [rows, plans] = await Promise.all([loadEntries(dataId, input.member_user_id), planMap(dataId)]);
  const st = openStatement(rows, plans, input.member_user_id, input.currency.toUpperCase(), input.period_key);
  if (st.entries.length === 0) throw new SalesError(409, "There is nothing to approve");
  if (st.total_minor !== input.expected_total_minor) throw new SalesError(409, "The total changed since you opened it. Check it and approve again.");
  if (st.total_minor <= 0) throw new SalesError(409, "Refunds cancel this month's commission. The balance carries into the next month.");
  const id = randomUUID();
  const changed = () => new SalesError(409, "This statement was approved or changed at the same time. Reload and try again.");
  try {
    await withRetry(() =>
      transaction(async (c) => {
        await c.query(
          `INSERT INTO sales_commission_statements (id, user_id, member_user_id, period_key, currency, total_minor, entry_count, status, approved_by) VALUES ($1, $2, $3, $4, $5, $6, $7, 'approved', $8)`,
          [id, dataId, st.member_user_id, st.period_key, st.currency, st.total_minor, st.entries.length, actor.userId]
        );
        for (const e of st.entries) {
          const res = await c.query<{ id: string }>(`UPDATE sales_commission_entries SET statement_id = $3, amount_minor = $4 WHERE user_id = $1 AND id = $2 AND statement_id IS NULL RETURNING id`, [dataId, e.row.id, id, e.amount]);
          if (res.rows.length === 0) throw changed();
        }
      })
    );
  } catch (err) {
    const code = (err as { code?: unknown; cause?: { code?: unknown } } | null)?.code ?? (err as { cause?: { code?: unknown } } | null)?.cause?.code;
    if (code === "23505") throw new SalesError(409, "That month was already approved for this person");
    throw err;
  }
  void emitEvent(dataId, { type: "commission.approved", entity: "commission_statement", entityId: id, data: { member_user_id: st.member_user_id, period_key: st.period_key, currency: st.currency, total_minor: st.total_minor, approved_by: actor.userId } });
  return getStatement(dataId, id);
}

export async function markStatementPaid(dataId: string, id: string, input: { payment_ref?: string | null }, actor: { userId: string }): Promise<StatementDTO> {
  const row = await withRetry(() =>
    queryOne<StatementRow>(
      `UPDATE sales_commission_statements SET status = 'paid', paid_at = NOW(), paid_by = $3, payment_ref = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'approved' RETURNING ${ST_COLS}`,
      [dataId, id, actor.userId, input.payment_ref ?? null]
    )
  );
  if (!row) {
    await getStatement(dataId, id);
    throw new SalesError(409, "This statement is already marked as paid");
  }
  void emitEvent(dataId, { type: "commission.paid", entity: "commission_statement", entityId: id, data: { member_user_id: row.member_user_id, period_key: row.period_key, currency: row.currency, total_minor: Number(row.total_minor), payment_ref: row.payment_ref } });
  return getStatement(dataId, id);
}

export async function listClosedStatements(dataId: string, opts: { status?: "approved" | "paid" | null; limit?: number } = {}): Promise<StatementDTO[]> {
  const params: unknown[] = [dataId];
  if (opts.status) params.push(opts.status);
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return (await query<StatementRow>(`SELECT ${ST_COLS} FROM sales_commission_statements WHERE user_id = $1${opts.status ? " AND status = $2" : ""} ORDER BY approved_at DESC, id DESC LIMIT $${params.length}`, params)).map(toStatement);
}

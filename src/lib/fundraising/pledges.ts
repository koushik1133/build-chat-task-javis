import { randomUUID } from "crypto";
import { z } from "zod";
import { Timestamp } from "@/lib/validation/timestamp";
import { assertScaleReady } from "@/lib/money/legacy-scale";
import { isLegacyScale, minorDigitsFor, storedMinor } from "@/lib/money/minor";
import { query, queryOne } from "@/lib/dsql";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { emailText } from "@/lib/i18n/email";
import { emailDate, recipientI18n } from "@/lib/money/email-locale";
import { FundError } from "./http";
import { donorMoney, donorTemplate } from "./messages";
import { money, sendDonorEmail } from "./notify";
import { DAY_MS, PLEDGE_SCHEDULES, PLEDGE_STATUSES, pledgeDueAt, pledgeInstalment, type PledgeSchedule, type PledgeStatus } from "./pure";

/** Pledges: a promise to give over time; gifts linked to the pledge fulfil it. */

interface PledgeRow {
  amount_scale?: number | null;
  id: string;
  user_id: string;
  contact_id: string;
  campaign_id: string | null;
  fund_id: string | null;
  total_minor: string | number;
  currency: string;
  schedule: string;
  installments: number;
  start_date: string | Date;
  next_due_at: string | Date | null;
  fulfilled_minor: string | number;
  status: string;
  notes: string | null;
  last_reminded_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}
const COLS = "id, user_id, contact_id, campaign_id, fund_id, total_minor, currency, schedule, installments, start_date, next_due_at, fulfilled_minor, status, notes, last_reminded_at, amount_scale, created_at, updated_at";

export interface PledgeDTO {
  id: string;
  contact_id: string;
  contact_name: string | null;
  contact_email: string | null;
  campaign_id: string | null;
  fund_id: string | null;
  total_minor: number;
  currency: string;
  schedule: PledgeSchedule;
  installments: number;
  start_date: string;
  next_due_at: string | null;
  fulfilled_minor: number;
  remaining_minor: number;
  next_instalment_minor: number;
  status: PledgeStatus;
  notes: string | null;
  last_reminded_at: string | null;
  created_at: string;
}
const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
const toDTO = (r: PledgeRow & { full_name?: string | null; email?: string | null }): PledgeDTO => {
  const total = storedMinor(Number(r.total_minor), r.currency, r.amount_scale);
  const done = storedMinor(Number(r.fulfilled_minor), r.currency, r.amount_scale);
  return {
    id: r.id,
    contact_id: r.contact_id,
    contact_name: r.full_name ?? null,
    contact_email: r.email ?? null,
    campaign_id: r.campaign_id,
    fund_id: r.fund_id,
    total_minor: total,
    currency: r.currency,
    schedule: (PLEDGE_SCHEDULES as readonly string[]).includes(r.schedule) ? (r.schedule as PledgeSchedule) : "one_time",
    installments: Number(r.installments),
    start_date: iso(r.start_date) ?? "",
    next_due_at: iso(r.next_due_at),
    fulfilled_minor: done,
    remaining_minor: Math.max(0, total - done),
    next_instalment_minor: pledgeInstalment(total, Number(r.installments), done),
    status: (PLEDGE_STATUSES as readonly string[]).includes(r.status) ? (r.status as PledgeStatus) : "open",
    notes: r.notes,
    last_reminded_at: iso(r.last_reminded_at),
    created_at: iso(r.created_at) ?? "",
  };
};

export const PledgeInputSchema = z
  .object({
    contact_id: z.string().min(1).max(100),
    campaign_id: z.string().min(1).max(100).nullable().optional(),
    fund_id: z.string().min(1).max(100).nullable().optional(),
    total_minor: z.number().int().min(1).max(100_000_000_000),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    schedule: z.enum(PLEDGE_SCHEDULES).default("one_time"),
    installments: z.number().int().min(1).max(120).default(1),
    start_date: Timestamp,
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

const JOIN = `SELECT ${COLS.split(", ").map((c) => `p.${c}`).join(", ")}, c.full_name, c.email FROM fund_pledges p LEFT JOIN crm_contacts c ON c.id = p.contact_id AND c.user_id = p.user_id`;

export async function createPledge(dataId: string, input: z.infer<typeof PledgeInputSchema>, actor: string | null): Promise<PledgeDTO> {
  if (!(await queryOne(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2`, [input.contact_id, dataId]))) throw new FundError("invalid_contact", "Contact not found");
  if (input.campaign_id && !(await queryOne(`SELECT id FROM fund_campaigns WHERE id = $1 AND user_id = $2`, [input.campaign_id, dataId]))) throw new FundError("invalid_campaign", "Campaign not found");
  if (input.fund_id && !(await queryOne(`SELECT id FROM fund_designations WHERE id = $1 AND user_id = $2`, [input.fund_id, dataId]))) throw new FundError("invalid_fund", "Fund not found");
  await assertScaleReady(dataId, "fundraising", input.currency);
  const installments = input.schedule === "one_time" ? 1 : input.installments;
  const id = randomUUID();
  await query(
    `INSERT INTO fund_pledges (id, user_id, contact_id, campaign_id, fund_id, total_minor, currency, schedule, installments, start_date, next_due_at, fulfilled_minor, status, notes, created_by, amount_scale)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, 0, 'open', $11, $12, $13)`,
    [id, dataId, input.contact_id, input.campaign_id ?? null, input.fund_id ?? null, input.total_minor, input.currency, input.schedule, installments, input.start_date, input.notes ?? null, actor, minorDigitsFor(input.currency)]
  );
  return (await getPledge(dataId, id)) as PledgeDTO;
}

export async function getPledge(dataId: string, id: string): Promise<PledgeDTO | null> {
  const r = await queryOne<PledgeRow & { full_name: string | null; email: string | null }>(`${JOIN} WHERE p.id = $1 AND p.user_id = $2`, [id, dataId]);
  return r ? toDTO(r) : null;
}

export async function listPledges(dataId: string, opts: { status?: PledgeStatus | null; contactId?: string | null; cursor?: Cursor | null; limit?: number } = {}): Promise<PledgeDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${JOIN} WHERE p.user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND p.status = $${params.length}`;
  }
  if (opts.contactId) {
    params.push(opts.contactId);
    sql += ` AND p.contact_id = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "p." });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  sql += ` ORDER BY ${keysetOrder("p.")} LIMIT $${params.length}`;
  return (await query<PledgeRow & { full_name: string | null; email: string | null }>(sql, params)).map(toDTO);
}

export async function cancelPledge(dataId: string, id: string): Promise<PledgeDTO> {
  const r = await queryOne<{ id: string }>(`UPDATE fund_pledges SET status = 'cancelled', next_due_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('open', 'overdue') RETURNING id`, [id, dataId]);
  if (!r) throw new FundError("not_open", "Pledge not found or already closed", 409);
  return (await getPledge(dataId, id)) as PledgeDTO;
}

/**
 * Recompute fulfilment from linked succeeded gifts (idempotent). The next due date moves forward one
 * period per instalment covered; a fully paid pledge is fulfilled.
 */
export async function refreshPledge(dataId: string, pledgeId: string): Promise<void> {
  const p = await queryOne<PledgeRow>(`SELECT ${COLS} FROM fund_pledges WHERE id = $1 AND user_id = $2`, [pledgeId, dataId]);
  // Amounts of two kinds never mix: a pledge still in hundredths is recomputed once it is converted.
  if (!p || p.status === "cancelled" || isLegacyScale(p.currency, p.amount_scale)) return;
  const agg = await queryOne<{ total: string }>(`SELECT COALESCE(SUM(amount_minor), 0) AS total FROM fund_donations WHERE user_id = $1 AND pledge_id = $2 AND status = 'succeeded' AND currency = $3`, [dataId, pledgeId, p.currency]);
  const fulfilled = Number(agg?.total ?? 0);
  const total = Number(p.total_minor);
  const schedule = (PLEDGE_SCHEDULES as readonly string[]).includes(p.schedule) ? (p.schedule as PledgeSchedule) : "one_time";
  let status: PledgeStatus = fulfilled >= total ? "fulfilled" : p.status === "overdue" ? "overdue" : "open";
  let next: Date | null = null;
  if (status !== "fulfilled") {
    const per = Math.ceil(total / Math.max(1, Number(p.installments)));
    const covered = Math.floor(fulfilled / Math.max(1, per));
    next = pledgeDueAt(new Date(p.start_date), schedule, covered);
    if (next.getTime() > Date.now()) status = "open";
  }
  await query(`UPDATE fund_pledges SET fulfilled_minor = $3, status = $4, next_due_at = $5, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'cancelled'`, [pledgeId, dataId, fulfilled, status, next ? next.toISOString() : null]);
}

/**
 * Cron: email a reminder 3 days before an instalment is due (once per instalment) and flag pledges
 * 30 days past due as overdue. Bounded per tick; safe to re-run.
 */
export async function sendPledgeReminders(limit = 100, now: Date = new Date()): Promise<{ reminded: number; overdue: number }> {
  const soon = new Date(now.getTime() + 3 * DAY_MS).toISOString();
  const due = await query<PledgeRow & { full_name: string | null; email: string | null }>(
    `${JOIN} WHERE p.status IN ('open', 'overdue') AND p.next_due_at IS NOT NULL AND p.next_due_at <= $1
       AND (p.last_reminded_at IS NULL OR p.last_reminded_at < p.next_due_at - INTERVAL '3 days')
     ORDER BY p.next_due_at ASC LIMIT $2`,
    [soon, Math.min(Math.max(limit, 1), 500)]
  );
  let reminded = 0;
  for (const p of due) {
    // Claim the reminder first so two workers never both email.
    const claimed = await query(`UPDATE fund_pledges SET last_reminded_at = $3 WHERE id = $1 AND user_id = $2 AND (last_reminded_at IS NULL OR last_reminded_at < next_due_at - INTERVAL '3 days') RETURNING id`, [p.id, p.user_id, now.toISOString()]);
    if (claimed.length === 0) continue;
    const dto = toDTO(p);
    const i18n = await recipientI18n(p.user_id, { contactId: p.contact_id, email: p.email });
    const sent = await sendDonorEmail(
      p.user_id,
      p.email,
      donorTemplate("donationPledgeReminder", i18n.locale, { date: emailDate(i18n, p.next_due_at as string | Date) }),
      { donor_name: p.full_name ?? emailText("email.donation.friend", i18n.locale), amount: donorMoney(i18n, i18n.locale, dto.next_instalment_minor, p.currency, money(dto.next_instalment_minor, p.currency)) },
      { kind: "fundraising_pledge_reminder", pledge_id: p.id, locale: i18n.locale }
    );
    if (sent) reminded++;
  }
  const overdue = await query(
    `UPDATE fund_pledges SET status = 'overdue', updated_at = NOW() WHERE id IN (SELECT id FROM fund_pledges WHERE status = 'open' AND next_due_at < $1 ORDER BY next_due_at ASC LIMIT 500) RETURNING id`,
    [new Date(now.getTime() - 30 * DAY_MS).toISOString()]
  );
  return { reminded, overdue: overdue.length };
}

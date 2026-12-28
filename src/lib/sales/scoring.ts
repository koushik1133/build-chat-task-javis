import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { tableExists } from "@/lib/table-exists";
import { assignLead } from "./assign";
import { SalesError } from "./errors";
import { getScoringSettings, scoringOrgs } from "./settings";
import { bandFor, coolBelow, DEFAULT_RULES, scoreLead, ScoreRuleSchema, type ActivitySignal, type ContactForScore, type LeadScoreDTO, type ScoreBand, type ScorePart, type ScoreRule, type ScoreRuleInput, type ScoringSettings } from "./types";

/** Lead scoring: rules, the signals behind them, recompute and the qualified threshold. */

interface RuleRow {
  id: string;
  label: string;
  kind: string;
  signal: string;
  op: string | null;
  value: string | null;
  points: number;
  half_life_days: number | null;
  max_points: number | null;
  active: boolean;
}

const RULE_COLS = "id, label, kind, signal, op, value, points, half_life_days, max_points, active";

export async function listRules(dataId: string): Promise<ScoreRule[]> {
  const rows = await query<RuleRow>(`SELECT ${RULE_COLS} FROM lead_score_rules WHERE user_id = $1 ORDER BY kind DESC, created_at ASC, id ASC LIMIT 200`, [dataId]);
  return rows.flatMap((r) => {
    const { id, ...rest } = r;
    const p = ScoreRuleSchema.safeParse(rest);
    return p.success ? [{ id, ...p.data }] : [];
  });
}

async function insertRule(dataId: string, r: ScoreRuleInput): Promise<string> {
  const id = randomUUID();
  await query(
    `INSERT INTO lead_score_rules (id, user_id, label, kind, signal, op, value, points, half_life_days, max_points, active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, dataId, r.label, r.kind, r.signal, r.op, r.value, r.points, r.half_life_days, r.max_points, r.active]
  );
  return id;
}

/**
 * Starter rules the first time scoring is opened. Deterministic ids keep two first visits from doubling them,
 * and the whole set goes in as ONE statement so a scoring run racing a first visit sees either none or all of
 * the starter rules, never a partial set (a partial set scores low and wrongly cools a qualified lead).
 */
export async function ensureRules(dataId: string): Promise<ScoreRule[]> {
  const have = await listRules(dataId);
  if (have.length) return have;
  const params: unknown[] = [];
  const tuples = DEFAULT_RULES.map((r, i) => {
    const at = params.length;
    params.push(`${dataId}:starter:${i}`, dataId, r.label, r.kind, r.signal, r.op, r.value, r.points, r.half_life_days, r.max_points);
    return `(${Array.from({ length: 10 }, (_, k) => `$${at + k + 1}`).join(", ")}, TRUE)`;
  });
  await query(
    `INSERT INTO lead_score_rules (id, user_id, label, kind, signal, op, value, points, half_life_days, max_points, active) VALUES ${tuples.join(", ")} ON CONFLICT (id) DO NOTHING`,
    params
  );
  return listRules(dataId);
}

export async function createRule(dataId: string, input: ScoreRuleInput): Promise<ScoreRule[]> {
  const n = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM lead_score_rules WHERE user_id = $1`, [dataId]);
  if (Number(n?.n ?? 0) >= 100) throw new SalesError(409, "A workspace can have 100 rules at most");
  await insertRule(dataId, input);
  return listRules(dataId);
}

export async function updateRule(dataId: string, id: string, r: ScoreRuleInput): Promise<ScoreRule[]> {
  const row = await queryOne<{ id: string }>(
    `UPDATE lead_score_rules SET label = $3, kind = $4, signal = $5, op = $6, value = $7, points = $8, half_life_days = $9, max_points = $10, active = $11, updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING id`,
    [dataId, id, r.label, r.kind, r.signal, r.op, r.value, r.points, r.half_life_days, r.max_points, r.active]
  );
  if (!row) throw new SalesError(404, "Rule not found");
  return listRules(dataId);
}

export async function deleteRule(dataId: string, id: string): Promise<ScoreRule[]> {
  const row = await queryOne<{ id: string }>(`DELETE FROM lead_score_rules WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id]);
  if (!row) throw new SalesError(404, "Rule not found");
  return listRules(dataId);
}

/* ---------- signals ---------- */

type Signals = Map<string, Partial<Record<ActivitySignal, string[]>>>;

const SIGNAL_SQL: ReadonlyArray<{ table: string; signal: ActivitySignal; sql: string }> = [
  { table: "form_submissions", signal: "form_submitted", sql: `SELECT contact_id, created_at AS at FROM form_submissions WHERE user_id = $1 AND contact_id = ANY($2) AND status <> 'spam' ORDER BY created_at DESC LIMIT 5000` },
  { table: "bookings", signal: "booking_made", sql: `SELECT contact_id, created_at AS at FROM bookings WHERE user_id = $1 AND contact_id = ANY($2) AND status IN ('confirmed', 'completed') ORDER BY created_at DESC LIMIT 5000` },
  { table: "bookings", signal: "booking_no_show", sql: `SELECT contact_id, starts_at AS at FROM bookings WHERE user_id = $1 AND contact_id = ANY($2) AND status = 'no_show' ORDER BY starts_at DESC LIMIT 5000` },
  { table: "quotes", signal: "quote_accepted", sql: `SELECT contact_id, accepted_at AS at FROM quotes WHERE user_id = $1 AND contact_id = ANY($2) AND accepted_at IS NOT NULL ORDER BY accepted_at DESC LIMIT 5000` },
  { table: "quotes", signal: "quote_declined", sql: `SELECT contact_id, declined_at AS at FROM quotes WHERE user_id = $1 AND contact_id = ANY($2) AND declined_at IS NOT NULL ORDER BY declined_at DESC LIMIT 5000` },
  { table: "invoices", signal: "invoice_paid", sql: `SELECT contact_id, paid_at AS at FROM invoices WHERE user_id = $1 AND contact_id = ANY($2) AND status = 'paid' AND paid_at IS NOT NULL ORDER BY paid_at DESC LIMIT 5000` },
  { table: "campaign_recipients", signal: "email_opened", sql: `SELECT contact_id, opened_at AS at FROM campaign_recipients WHERE user_id = $1 AND contact_id = ANY($2) AND opened_at IS NOT NULL ORDER BY opened_at DESC LIMIT 5000` },
  { table: "campaign_recipients", signal: "email_clicked", sql: `SELECT contact_id, clicked_at AS at FROM campaign_recipients WHERE user_id = $1 AND contact_id = ANY($2) AND clicked_at IS NOT NULL ORDER BY clicked_at DESC LIMIT 5000` },
  { table: "tickets", signal: "ticket_opened", sql: `SELECT contact_id, created_at AS at FROM tickets WHERE user_id = $1 AND contact_id = ANY($2) ORDER BY created_at DESC LIMIT 5000` },
  { table: "crm_activities", signal: "activity_logged", sql: `SELECT contact_id, created_at AS at FROM crm_activities WHERE user_id = $1 AND contact_id = ANY($2) ORDER BY created_at DESC LIMIT 5000` },
  { table: "contact_optouts", signal: "unsubscribed", sql: `SELECT contact_id, created_at AS at FROM contact_optouts WHERE user_id = $1 AND contact_id = ANY($2) ORDER BY created_at DESC LIMIT 5000` },
];

async function collectSignals(dataId: string, contacts: ReadonlyArray<{ id: string; phone: string | null }>): Promise<Signals> {
  const out: Signals = new Map();
  const ids = contacts.map((c) => c.id);
  const put = (id: string, signal: ActivitySignal, at: string | Date | null) => {
    if (!at) return;
    const s = out.get(id) ?? {};
    (s[signal] ??= []).push(new Date(at).toISOString());
    out.set(id, s);
  };
  for (const src of SIGNAL_SQL) {
    if (!(await tableExists(src.table))) continue;
    for (const r of await query<{ contact_id: string; at: string | Date | null }>(src.sql, [dataId, ids])) put(r.contact_id, src.signal, r.at);
  }
  // Messages: the customer's own turns only, so our texts to them never raise a score.
  const byPhone = new Map(contacts.flatMap((c) => (c.phone ? [[c.phone, c.id] as const] : [])));
  const convs = await query<{ contact_id: string | null; from_number: string; messages: string | null }>(
    `SELECT contact_id, from_number, messages FROM messaging_conversations WHERE user_id = $1 AND (contact_id = ANY($2) OR from_number = ANY($3)) ORDER BY updated_at DESC LIMIT 500`,
    [dataId, ids, [...byPhone.keys()]]
  );
  for (const c of convs) {
    const id = c.contact_id && ids.includes(c.contact_id) ? c.contact_id : byPhone.get(c.from_number);
    if (!id) continue;
    let turns: unknown = [];
    try {
      turns = JSON.parse(c.messages ?? "[]");
    } catch {
      // unreadable thread
    }
    // One conversation day counts once, however many lines were typed.
    const days = new Map<string, string>();
    for (const t of Array.isArray(turns) ? (turns as Array<{ role?: unknown; ts?: unknown }>) : []) if (t?.role === "user" && typeof t.ts === "string" && Number.isFinite(Date.parse(t.ts))) days.set(t.ts.slice(0, 10), t.ts);
    for (const ts of days.values()) put(id, "message_received", ts);
  }
  return out;
}

/* ---------- recompute ---------- */

interface ContactRow {
  id: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  role: string | null;
  lifecycle: string | null;
  tags: string | null;
  language: string | null;
}

function toContact(r: ContactRow): ContactForScore {
  let tags: string[] = [];
  try {
    const v: unknown = JSON.parse(r.tags || "[]");
    if (Array.isArray(v)) tags = v.map(String);
  } catch {
    // no tags
  }
  return { email: r.email, phone: r.phone, company: r.company, role: r.role, lifecycle: r.lifecycle, tags, language: r.language };
}

/** Score these contacts now. Crossing the qualified line emits `lead.qualified` once, even under overlapping runs. */
export async function scoreContacts(dataId: string, contactIds: ReadonlyArray<string>, opts: { settings?: ScoringSettings; rules?: ScoreRule[]; now?: Date } = {}): Promise<{ scored: number; qualified: number }> {
  const settings = opts.settings ?? (await getScoringSettings(dataId));
  if (!settings.enabled || contactIds.length === 0) return { scored: 0, qualified: 0 };
  const now = opts.now ?? new Date();
  const rules = opts.rules ?? (await ensureRules(dataId));
  const contacts = await query<ContactRow>(`SELECT id, email, phone, company, role, lifecycle, tags, language FROM crm_contacts WHERE user_id = $1 AND id = ANY($2) AND deleted_at IS NULL`, [dataId, contactIds.slice(0, 500)]);
  if (contacts.length === 0) return { scored: 0, qualified: 0 };
  const signals = await collectSignals(dataId, contacts);
  let qualified = 0;
  for (const c of contacts) {
    const r = scoreLead(rules, toContact(c), signals.get(c.id) ?? {}, now);
    const band = bandFor(r.score, settings);
    await withRetry(() =>
      query(
        `INSERT INTO lead_scores (id, user_id, contact_id, score, fit_score, activity_score, band, breakdown, computed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (user_id, contact_id) DO UPDATE SET score = EXCLUDED.score, fit_score = EXCLUDED.fit_score, activity_score = EXCLUDED.activity_score, band = EXCLUDED.band, breakdown = EXCLUDED.breakdown, computed_at = NOW()`,
        [randomUUID(), dataId, c.id, r.score, r.fit, r.activity, band, JSON.stringify(r.parts)]
      )
    );
    if (band === "qualified") {
      const first = await withRetry(() => queryOne<{ owner_user_id: string | null }>(`UPDATE lead_scores SET qualified_at = NOW() WHERE user_id = $1 AND contact_id = $2 AND qualified_at IS NULL RETURNING owner_user_id`, [dataId, c.id]));
      if (first) {
        qualified++;
        void emitEvent(dataId, { type: "lead.qualified", entity: "contact", entityId: c.id, data: { score: r.score, fit: r.fit, activity: r.activity, reasons: r.parts.slice(0, 5).map((p) => ({ label: p.label, points: p.points })) } });
      }
      // Also covers a lead nobody was available for last time.
      if (settings.auto_assign && settings.pool.length && (!first || !first.owner_user_id)) await assignLead(dataId, c.id, settings.pool, now).catch((err: unknown) => console.error("[sales] assignment failed:", err));
    } else if (r.score < coolBelow(settings.qualified_at)) {
      await query(`UPDATE lead_scores SET qualified_at = NULL WHERE user_id = $1 AND contact_id = $2 AND qualified_at IS NOT NULL`, [dataId, c.id]);
    }
  }
  return { scored: contacts.length, qualified };
}

/** Background: re-score contacts whose score is missing or over six hours old (activity and decay). */
export async function runLeadScoring(limit = 300, opts: { only?: string } = {}): Promise<{ scored: number; qualified: number }> {
  const out = { scored: 0, qualified: 0 };
  const all = opts.only ? [opts.only] : await scoringOrgs();
  // Start at a random org: a start worked out from the clock repeats itself at a fixed cadence and leaves some out.
  const start = all.length ? Math.floor(Math.random() * all.length) : 0;
  const orgs = [...all.slice(start), ...all.slice(0, start)];
  for (const dataId of orgs) {
    const left = limit - out.scored;
    if (left <= 0) break;
    const stale = await query<{ id: string }>(
      `SELECT c.id FROM crm_contacts c LEFT JOIN lead_scores s ON s.contact_id = c.id AND s.user_id = c.user_id
        WHERE c.user_id = $1 AND c.deleted_at IS NULL AND (s.id IS NULL OR s.computed_at < NOW() - INTERVAL '6 hours') ORDER BY s.computed_at ASC NULLS FIRST LIMIT $2`,
      [dataId, Math.min(left, 200)]
    );
    if (stale.length === 0) continue;
    const r = await scoreContacts(dataId, stale.map((s) => s.id)).catch((err: unknown) => {
      console.error(`[sales] scoring ${dataId} failed:`, err);
      return { scored: 0, qualified: 0 };
    });
    out.scored += r.scored;
    out.qualified += r.qualified;
  }
  return out;
}

/** Rescore a whole org after its rules or thresholds change (the sweep picks the rows up). */
export async function markStale(dataId: string): Promise<void> {
  const { updateInBatches } = await import("@/lib/db/batch");
  await updateInBatches("lead_scores", "computed_at = 'epoch'::timestamptz", "user_id = $1", [dataId], []);
}

interface ScoreRow {
  contact_id: string;
  contact_name: string | null;
  contact_email: string | null;
  score: number;
  fit_score: number;
  activity_score: number;
  band: string;
  breakdown: string;
  qualified_at: string | Date | null;
  owner_user_id: string | null;
  computed_at: string | Date;
}

const SCORE_SELECT = `SELECT s.contact_id, c.full_name AS contact_name, c.email AS contact_email, s.score, s.fit_score, s.activity_score, s.band, s.breakdown, s.qualified_at, s.owner_user_id, s.computed_at
  FROM lead_scores s JOIN crm_contacts c ON c.id = s.contact_id AND c.user_id = s.user_id AND c.deleted_at IS NULL`;

function toScore(r: ScoreRow): LeadScoreDTO {
  let parts: ScorePart[] = [];
  try {
    const v: unknown = JSON.parse(r.breakdown);
    if (Array.isArray(v)) parts = v as ScorePart[];
  } catch {
    // no breakdown
  }
  return {
    contact_id: r.contact_id,
    contact_name: r.contact_name,
    contact_email: r.contact_email,
    score: Number(r.score),
    fit_score: Number(r.fit_score),
    activity_score: Number(r.activity_score),
    band: (["cold", "warm", "qualified"].includes(r.band) ? r.band : "cold") as ScoreBand,
    breakdown: parts,
    qualified_at: r.qualified_at ? new Date(r.qualified_at).toISOString() : null,
    owner_user_id: r.owner_user_id,
    computed_at: new Date(r.computed_at).toISOString(),
  };
}

export async function listScores(dataId: string, opts: { band?: ScoreBand | null; owner?: string | null; limit?: number } = {}): Promise<LeadScoreDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["s.user_id = $1"];
  if (opts.band) {
    params.push(opts.band);
    where.push(`s.band = $${params.length}`);
  }
  if (opts.owner) {
    params.push(opts.owner);
    where.push(`s.owner_user_id = $${params.length}`);
  }
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return (await query<ScoreRow>(`${SCORE_SELECT} WHERE ${where.join(" AND ")} ORDER BY s.score DESC, s.contact_id ASC LIMIT $${params.length}`, params)).map(toScore);
}

export async function getScore(dataId: string, contactId: string): Promise<LeadScoreDTO | null> {
  const r = await queryOne<ScoreRow>(`${SCORE_SELECT} WHERE s.user_id = $1 AND s.contact_id = $2`, [dataId, contactId]);
  return r ? toScore(r) : null;
}

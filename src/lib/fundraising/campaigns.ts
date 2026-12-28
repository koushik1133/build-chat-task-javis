import { randomUUID } from "crypto";
import { z } from "zod";
import { assertScaleReady } from "@/lib/money/legacy-scale";
import { minorDigitsFor, storedMinor } from "@/lib/money/minor";
import { query, queryOne } from "@/lib/dsql";
import { likeContains } from "@/lib/like";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { FundError } from "./http";
import { CAMPAIGN_STATUSES, RECURRING_INTERVALS, RESERVED_CAMPAIGN_SLUGS, progressOf, slugify, type CampaignStatus, type Progress, type RecurringInterval } from "./pure";
import { resolveCurrency } from "@/lib/money/workspace-currency";
import { partialOf } from "@/lib/validation/partial";
import { Timestamp } from "@/lib/validation/timestamp";

/** Campaigns, designations (funds) and matching sponsors. */

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
function jsonArr<T>(raw: string | null, guard: (v: unknown) => v is T): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter(guard) : [];
  } catch {
    return [];
  }
}
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 100;
const isInterval = (v: unknown): v is RecurringInterval => typeof v === "string" && (RECURRING_INTERVALS as readonly string[]).includes(v);

/* ─── Designations ───────────────────────────────────────────────────── */

export interface DesignationDTO {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  restricted: boolean;
  active: boolean;
  created_at: string;
}
interface DesignationRow {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  restricted: boolean;
  active: boolean;
  created_at: string | Date;
}
const toDesignation = (r: DesignationRow): DesignationDTO => ({ id: r.id, name: r.name, code: r.code, description: r.description, restricted: Boolean(r.restricted), active: Boolean(r.active), created_at: iso(r.created_at) ?? "" });

export const DesignationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    code: z.string().trim().max(40).nullable().optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    restricted: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict();

export async function listDesignations(dataId: string, opts: { activeOnly?: boolean } = {}): Promise<DesignationDTO[]> {
  const rows = await query<DesignationRow>(
    `SELECT id, name, code, description, restricted, active, created_at FROM fund_designations WHERE user_id = $1 ${opts.activeOnly ? "AND active = TRUE" : ""} ORDER BY name ASC LIMIT 200`,
    [dataId]
  );
  return rows.map(toDesignation);
}

export async function createDesignation(dataId: string, input: z.infer<typeof DesignationInputSchema>): Promise<DesignationDTO> {
  const r = await queryOne<DesignationRow>(
    `INSERT INTO fund_designations (id, user_id, name, code, description, restricted, active) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, name, code, description, restricted, active, created_at`,
    [randomUUID(), dataId, input.name, input.code ?? null, input.description ?? null, input.restricted ?? false, input.active ?? true]
  );
  if (!r) throw new Error("designation insert returned no row");
  return toDesignation(r);
}

export async function updateDesignation(dataId: string, id: string, input: Partial<z.infer<typeof DesignationInputSchema>>): Promise<DesignationDTO> {
  const r = await queryOne<DesignationRow>(
    `UPDATE fund_designations SET name = COALESCE($3, name), code = CASE WHEN $4::boolean THEN $5 ELSE code END, description = CASE WHEN $6::boolean THEN $7 ELSE description END,
       restricted = COALESCE($8, restricted), active = COALESCE($9, active), updated_at = NOW()
     WHERE id = $1 AND user_id = $2 RETURNING id, name, code, description, restricted, active, created_at`,
    [id, dataId, input.name ?? null, input.code !== undefined, input.code ?? null, input.description !== undefined, input.description ?? null, input.restricted ?? null, input.active ?? null]
  );
  if (!r) throw new FundError("not_found", "Fund not found", 404);
  return toDesignation(r);
}

/* ─── Campaigns ──────────────────────────────────────────────────────── */

export interface CampaignRow {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  summary: string | null;
  story_md: string | null;
  cover_url: string | null;
  goal_minor: string | number;
  currency: string;
  starts_at: string | Date | null;
  ends_at: string | Date | null;
  status: string;
  suggested_amounts: string | null;
  allow_custom: boolean;
  min_amount_minor: number;
  recurring_options: string | null;
  allow_cover_fees: boolean;
  default_cover_fees: boolean;
  allow_tribute: boolean;
  allow_peer_pages: boolean;
  fund_ids: string | null;
  default_fund_id: string | null;
  thank_you_subject: string | null;
  thank_you_body: string | null;
  goal_reached_at: string | Date | null;
  /** NULL: written as hundredths (see src/lib/money/legacy-scale.ts). */
  amount_scale?: number | null;
  created_at: string | Date;
  updated_at: string | Date;
}
export const CAMPAIGN_COLS =
  "id, user_id, slug, title, summary, story_md, cover_url, goal_minor, currency, starts_at, ends_at, status, suggested_amounts, allow_custom, min_amount_minor, recurring_options, allow_cover_fees, default_cover_fees, allow_tribute, allow_peer_pages, fund_ids, default_fund_id, thank_you_subject, thank_you_body, goal_reached_at, amount_scale, created_at, updated_at";

/** A campaign's goal in its currency's own minor units. */
export const campaignGoal = (r: Pick<CampaignRow, "goal_minor" | "currency" | "amount_scale">): number => storedMinor(Number(r.goal_minor), r.currency, r.amount_scale);

export interface CampaignDTO {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  story_md: string | null;
  cover_url: string | null;
  goal_minor: number;
  currency: string;
  starts_at: string | null;
  ends_at: string | null;
  status: CampaignStatus;
  suggested_amounts: number[];
  allow_custom: boolean;
  min_amount_minor: number;
  recurring_options: RecurringInterval[];
  allow_cover_fees: boolean;
  default_cover_fees: boolean;
  allow_tribute: boolean;
  allow_peer_pages: boolean;
  fund_ids: string[];
  default_fund_id: string | null;
  thank_you_subject: string | null;
  thank_you_body: string | null;
  goal_reached_at: string | null;
  progress: Progress;
  created_at: string;
  updated_at: string;
}

export function toCampaignDTO(r: CampaignRow, progress?: Progress): CampaignDTO {
  const goal = campaignGoal(r);
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    summary: r.summary,
    story_md: r.story_md,
    cover_url: r.cover_url,
    goal_minor: goal,
    currency: r.currency,
    starts_at: iso(r.starts_at),
    ends_at: iso(r.ends_at),
    status: (CAMPAIGN_STATUSES as readonly string[]).includes(r.status) ? (r.status as CampaignStatus) : "draft",
    suggested_amounts: jsonArr(r.suggested_amounts, isInt).slice(0, 8).map((n) => storedMinor(n, r.currency, r.amount_scale)),
    allow_custom: Boolean(r.allow_custom),
    min_amount_minor: Math.max(1, storedMinor(Number(r.min_amount_minor), r.currency, r.amount_scale)),
    recurring_options: jsonArr(r.recurring_options, isInterval),
    allow_cover_fees: Boolean(r.allow_cover_fees),
    default_cover_fees: Boolean(r.default_cover_fees),
    allow_tribute: Boolean(r.allow_tribute),
    allow_peer_pages: Boolean(r.allow_peer_pages),
    fund_ids: jsonArr(r.fund_ids, isStr),
    default_fund_id: r.default_fund_id,
    thank_you_subject: r.thank_you_subject,
    thank_you_body: r.thank_you_body,
    goal_reached_at: iso(r.goal_reached_at),
    progress: progress ?? progressOf(0, 0, goal, 0, 0),
    created_at: iso(r.created_at) ?? "",
    updated_at: iso(r.updated_at) ?? "",
  };
}

const SafeUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((u) => u.startsWith("/") ? !u.startsWith("//") : /^https:\/\//i.test(u), "Use an https:// URL or a site-relative path");
const Currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const IsoDate = Timestamp;

const CampaignFields = {
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().max(400).nullable().optional(),
  story_md: z.string().max(20_000).nullable().optional(),
  cover_url: SafeUrl.nullable().optional(),
  goal_minor: z.number().int().min(0).max(100_000_000_000),
  starts_at: IsoDate.nullable().optional(),
  ends_at: IsoDate.nullable().optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  suggested_amounts: z.array(z.number().int().min(1).max(100_000_000)).max(8).optional(),
  allow_custom: z.boolean().optional(),
  min_amount_minor: z.number().int().min(1).max(100_000_000).optional(),
  recurring_options: z.array(z.enum(RECURRING_INTERVALS)).max(2).optional(),
  allow_cover_fees: z.boolean().optional(),
  default_cover_fees: z.boolean().optional(),
  allow_tribute: z.boolean().optional(),
  allow_peer_pages: z.boolean().optional(),
  fund_ids: z.array(z.string().min(1).max(100)).max(30).optional(),
  default_fund_id: z.string().min(1).max(100).nullable().optional(),
  thank_you_subject: z.string().trim().max(200).nullable().optional(),
  thank_you_body: z.string().trim().max(5000).nullable().optional(),
};

export const CampaignInputSchema = z
  .object({ ...CampaignFields, slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,59}$/).optional(), currency: Currency.optional() })
  .strict();
export type CampaignInput = z.infer<typeof CampaignInputSchema>;
export const CampaignPatchSchema = partialOf(z.object(CampaignFields)).strict();
export type CampaignPatch = z.infer<typeof CampaignPatchSchema>;

async function assertFunds(dataId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const rows = await query<{ id: string }>(`SELECT id FROM fund_designations WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, [...new Set(ids)]]);
  if (rows.length !== new Set(ids).size) throw new FundError("invalid_fund", "Unknown fund");
}

async function uniqueSlug(dataId: string, base: string): Promise<string> {
  let slug = RESERVED_CAMPAIGN_SLUGS.includes(base) ? `${base}-1` : base;
  for (let i = 2; i < 50; i++) {
    if (!(await queryOne(`SELECT id FROM fund_campaigns WHERE user_id = $1 AND slug = $2`, [dataId, slug]))) return slug;
    slug = `${base.slice(0, 54)}-${i}`;
  }
  return `${base.slice(0, 40)}-${randomUUID().slice(0, 6)}`;
}

function checkDates(starts: string | null | undefined, ends: string | null | undefined): void {
  if (starts && ends && new Date(ends).getTime() <= new Date(starts).getTime()) throw new FundError("invalid_dates", "The end date must be after the start date");
}

export async function createCampaign(dataId: string, input: CampaignInput, actor: string | null): Promise<CampaignDTO> {
  checkDates(input.starts_at, input.ends_at);
  const fundIds = input.fund_ids ?? [];
  if (input.default_fund_id && !fundIds.includes(input.default_fund_id)) fundIds.push(input.default_fund_id);
  await assertFunds(dataId, fundIds);
  let slug: string;
  if (input.slug) {
    if (RESERVED_CAMPAIGN_SLUGS.includes(input.slug)) throw new FundError("slug_reserved", "That link name is reserved");
    if (await queryOne(`SELECT id FROM fund_campaigns WHERE user_id = $1 AND slug = $2`, [dataId, input.slug])) throw new FundError("slug_taken", "That link name is already used", 409);
    slug = input.slug;
  } else {
    slug = await uniqueSlug(dataId, slugify(input.title));
  }
  const id = randomUUID();
  const currency = await resolveCurrency(dataId, input.currency);
  const row = await queryOne<CampaignRow>(
    `INSERT INTO fund_campaigns (id, user_id, slug, title, summary, story_md, cover_url, goal_minor, currency, starts_at, ends_at, status, suggested_amounts, allow_custom, min_amount_minor,
       recurring_options, allow_cover_fees, default_cover_fees, allow_tribute, allow_peer_pages, fund_ids, default_fund_id, thank_you_subject, thank_you_body, created_by, amount_scale)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)
     ON CONFLICT (user_id, slug) DO NOTHING RETURNING ${CAMPAIGN_COLS}`,
    [
      id, dataId, slug, input.title, input.summary ?? null, input.story_md ?? null, input.cover_url ?? null, input.goal_minor, currency,
      input.starts_at ?? null, input.ends_at ?? null, input.status ?? "draft", JSON.stringify(input.suggested_amounts ?? [2500, 5000, 10000, 25000]),
      input.allow_custom ?? true, input.min_amount_minor ?? 100, JSON.stringify(input.recurring_options ?? ["month"]), input.allow_cover_fees ?? true,
      input.default_cover_fees ?? true, input.allow_tribute ?? true, input.allow_peer_pages ?? false, JSON.stringify(fundIds), input.default_fund_id ?? null,
      input.thank_you_subject ?? null, input.thank_you_body ?? null, actor, minorDigitsFor(currency),
    ]
  );
  if (!row) throw new FundError("slug_taken", "That link name is already used", 409);
  return toCampaignDTO(row);
}

export async function getCampaignRow(dataId: string, id: string): Promise<CampaignRow | null> {
  return queryOne<CampaignRow>(`SELECT ${CAMPAIGN_COLS} FROM fund_campaigns WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

export async function getCampaignBySlug(dataId: string, slug: string): Promise<CampaignRow | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) return null;
  return queryOne<CampaignRow>(`SELECT ${CAMPAIGN_COLS} FROM fund_campaigns WHERE user_id = $1 AND slug = $2`, [dataId, slug]);
}

export async function updateCampaign(dataId: string, id: string, patch: CampaignPatch): Promise<CampaignDTO> {
  const cur = await getCampaignRow(dataId, id);
  if (!cur) throw new FundError("not_found", "Campaign not found", 404);
  const dto = toCampaignDTO(cur);
  checkDates(patch.starts_at !== undefined ? patch.starts_at : dto.starts_at, patch.ends_at !== undefined ? patch.ends_at : dto.ends_at);
  const fundIds = patch.fund_ids ?? dto.fund_ids;
  const defFund = patch.default_fund_id !== undefined ? patch.default_fund_id : dto.default_fund_id;
  if (defFund && !fundIds.includes(defFund)) fundIds.push(defFund);
  if (patch.fund_ids || patch.default_fund_id) await assertFunds(dataId, fundIds);
  const v = <K extends keyof CampaignPatch>(k: K, fallback: unknown) => (patch[k] !== undefined ? patch[k] : fallback);
  const row = await queryOne<CampaignRow>(
    `UPDATE fund_campaigns SET title = $3, summary = $4, story_md = $5, cover_url = $6, goal_minor = $7, starts_at = $8, ends_at = $9, status = $10, suggested_amounts = $11,
       allow_custom = $12, min_amount_minor = $13, recurring_options = $14, allow_cover_fees = $15, default_cover_fees = $16, allow_tribute = $17, allow_peer_pages = $18,
       fund_ids = $19, default_fund_id = $20, thank_you_subject = $21, thank_you_body = $22, amount_scale = $23,
       goal_reached_at = CASE WHEN $7::bigint > $24::bigint THEN NULL ELSE goal_reached_at END, updated_at = NOW()
     WHERE id = $1 AND user_id = $2 RETURNING ${CAMPAIGN_COLS}`,
    [
      id, dataId, v("title", dto.title), v("summary", dto.summary), v("story_md", dto.story_md), v("cover_url", dto.cover_url), v("goal_minor", dto.goal_minor),
      v("starts_at", dto.starts_at), v("ends_at", dto.ends_at), v("status", dto.status), JSON.stringify(v("suggested_amounts", dto.suggested_amounts)),
      v("allow_custom", dto.allow_custom), v("min_amount_minor", dto.min_amount_minor), JSON.stringify(v("recurring_options", dto.recurring_options)),
      v("allow_cover_fees", dto.allow_cover_fees), v("default_cover_fees", dto.default_cover_fees), v("allow_tribute", dto.allow_tribute), v("allow_peer_pages", dto.allow_peer_pages),
      JSON.stringify(fundIds), defFund, v("thank_you_subject", dto.thank_you_subject), v("thank_you_body", dto.thank_you_body), minorDigitsFor(cur.currency), dto.goal_minor,
    ]
  );
  if (!row) throw new FundError("not_found", "Campaign not found", 404);
  const [p] = await campaignProgress(dataId, [row]);
  return toCampaignDTO(row, p);
}

/** Raised (succeeded gifts in the campaign currency, excluding covered fees) + matched, per campaign. */
export async function campaignProgress(dataId: string, rows: readonly CampaignRow[]): Promise<Progress[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [gifts, matches] = await Promise.all([
    query<{ campaign_id: string; currency: string; raised: string; gifts: string; donors: string }>(
      `SELECT campaign_id, currency, COALESCE(SUM(amount_minor), 0) AS raised, COUNT(*) AS gifts, COUNT(DISTINCT contact_id) AS donors
         FROM fund_donations WHERE user_id = $1 AND campaign_id = ANY($2::text[]) AND status = 'succeeded' GROUP BY campaign_id, currency`,
      [dataId, ids]
    ),
    query<{ campaign_id: string; matched: string }>(
      `SELECT campaign_id, COALESCE(SUM(amount_minor), 0) AS matched FROM fund_match_allocations WHERE user_id = $1 AND campaign_id = ANY($2::text[]) AND reversed = FALSE GROUP BY campaign_id`,
      [dataId, ids]
    ),
  ]);
  return rows.map((r) => {
    const g = gifts.find((x) => x.campaign_id === r.id && x.currency === r.currency);
    const m = matches.find((x) => x.campaign_id === r.id);
    return progressOf(Number(g?.raised ?? 0), Number(m?.matched ?? 0), campaignGoal(r), Number(g?.donors ?? 0), Number(g?.gifts ?? 0));
  });
}

export async function getCampaign(dataId: string, id: string): Promise<CampaignDTO | null> {
  const row = await getCampaignRow(dataId, id);
  if (!row) return null;
  const [p] = await campaignProgress(dataId, [row]);
  return toCampaignDTO(row, p);
}

export interface ListCampaignsOpts {
  status?: CampaignStatus | null;
  q?: string | null;
  cursor?: Cursor | null;
  limit?: number;
}

export async function listCampaigns(dataId: string, opts: ListCampaignsOpts = {}): Promise<CampaignDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${CAMPAIGN_COLS} FROM fund_campaigns WHERE user_id = $1`;
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND status = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim().toLowerCase().slice(0, 100)));
    sql += ` AND (lower(title) LIKE $${params.length} OR slug LIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  const rows = await query<CampaignRow>(sql, params);
  const progress = await campaignProgress(dataId, rows);
  return rows.map((r, i) => toCampaignDTO(r, progress[i]));
}

/** A campaign takes gifts when active and inside its date window. */
export function campaignOpen(c: Pick<CampaignDTO, "status" | "starts_at" | "ends_at">, now: Date = new Date()): boolean {
  if (c.status !== "active") return false;
  if (c.starts_at && new Date(c.starts_at).getTime() > now.getTime()) return false;
  if (c.ends_at && new Date(c.ends_at).getTime() < now.getTime()) return false;
  return true;
}

/* ─── Matching sponsors ──────────────────────────────────────────────── */

export interface MatchDTO {
  id: string;
  campaign_id: string;
  sponsor_name: string;
  ratio_bp: number;
  cap_minor: number;
  matched_minor: number;
  currency: string;
  starts_at: string | null;
  ends_at: string | null;
  status: string;
  sort: number;
  created_at: string;
}
interface MatchRow {
  id: string;
  campaign_id: string;
  sponsor_name: string;
  ratio_bp: number;
  cap_minor: string | number;
  matched_minor: string | number;
  currency: string;
  starts_at: string | Date | null;
  ends_at: string | Date | null;
  status: string;
  sort: number;
  amount_scale?: number | null;
  created_at: string | Date;
}
export const MATCH_COLS = "id, campaign_id, sponsor_name, ratio_bp, cap_minor, matched_minor, currency, starts_at, ends_at, status, sort, amount_scale, created_at";
export const toMatchDTO = (r: MatchRow): MatchDTO => ({
  id: r.id,
  campaign_id: r.campaign_id,
  sponsor_name: r.sponsor_name,
  ratio_bp: Number(r.ratio_bp),
  cap_minor: storedMinor(Number(r.cap_minor), r.currency, r.amount_scale),
  matched_minor: Number(r.matched_minor),
  currency: r.currency,
  starts_at: iso(r.starts_at),
  ends_at: iso(r.ends_at),
  status: r.status,
  sort: Number(r.sort),
  created_at: iso(r.created_at) ?? "",
});

export const MatchInputSchema = z
  .object({
    sponsor_name: z.string().trim().min(1).max(160),
    ratio_bp: z.number().int().min(100).max(100_000).default(10000),
    cap_minor: z.number().int().min(1).max(100_000_000_000),
    starts_at: IsoDate.nullable().optional(),
    ends_at: IsoDate.nullable().optional(),
    sort: z.number().int().min(0).max(1000).optional(),
  })
  .strict();
export const MatchPatchSchema = z
  .object({ sponsor_name: z.string().trim().min(1).max(160).optional(), cap_minor: z.number().int().min(1).max(100_000_000_000).optional(), status: z.enum(["active", "paused", "ended"]).optional(), ends_at: IsoDate.nullable().optional() })
  .strict();

export async function listMatches(dataId: string, campaignId: string): Promise<MatchDTO[]> {
  return (await query<MatchRow>(`SELECT ${MATCH_COLS} FROM fund_matches WHERE user_id = $1 AND campaign_id = $2 ORDER BY sort ASC, created_at ASC`, [dataId, campaignId])).map(toMatchDTO);
}

export async function createMatch(dataId: string, campaignId: string, input: z.infer<typeof MatchInputSchema>): Promise<MatchDTO> {
  const c = await getCampaignRow(dataId, campaignId);
  if (!c) throw new FundError("not_found", "Campaign not found", 404);
  checkDates(input.starts_at, input.ends_at);
  await assertScaleReady(dataId, "fundraising", c.currency);
  const r = await queryOne<MatchRow>(
    `INSERT INTO fund_matches (id, user_id, campaign_id, sponsor_name, ratio_bp, cap_minor, matched_minor, currency, starts_at, ends_at, status, sort, amount_scale)
     VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9, 'active', $10, $11) RETURNING ${MATCH_COLS}`,
    [randomUUID(), dataId, campaignId, input.sponsor_name, input.ratio_bp, input.cap_minor, c.currency, input.starts_at ?? null, input.ends_at ?? null, input.sort ?? 0, minorDigitsFor(c.currency)]
  );
  if (!r) throw new Error("match insert returned no row");
  return toMatchDTO(r);
}

export async function updateMatch(dataId: string, id: string, patch: z.infer<typeof MatchPatchSchema>): Promise<MatchDTO> {
  const cur = await queryOne<{ currency: string }>(`SELECT currency FROM fund_matches WHERE id = $1 AND user_id = $2`, [id, dataId]);
  if (!cur) throw new FundError("not_found", "Match not found", 404);
  if (patch.cap_minor !== undefined) await assertScaleReady(dataId, "fundraising", cur.currency);
  const r = await queryOne<MatchRow>(
    `UPDATE fund_matches SET sponsor_name = COALESCE($3, sponsor_name), cap_minor = GREATEST(COALESCE($4, cap_minor), matched_minor), status = COALESCE($5, status),
       ends_at = CASE WHEN $6::boolean THEN $7::timestamptz ELSE ends_at END, updated_at = NOW()
     WHERE id = $1 AND user_id = $2 RETURNING ${MATCH_COLS}`,
    [id, dataId, patch.sponsor_name ?? null, patch.cap_minor ?? null, patch.status ?? null, patch.ends_at !== undefined, patch.ends_at ?? null]
  );
  if (!r) throw new FundError("not_found", "Match not found", 404);
  return toMatchDTO(r);
}

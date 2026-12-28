import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { minorDigitsFor, storedMinor } from "@/lib/money/minor";
import { RecruitingError } from "./errors";
import {
  FORM_FIELD_TYPES,
  normalizeCriteria,
  normalizeFormFields,
  normalizeStages,
  POSTING_EMPLOYMENT_TYPES,
  POSTING_STATUSES,
  SALARY_PERIODS,
  slugifyTitle,
  type Criterion,
  type FormField,
  type PostingDTO,
  type PostingEmploymentType,
  type PostingStatus,
  type PublicPostingDTO,
  type SalaryPeriod,
  type Stage,
} from "./types";
import { partialOf } from "@/lib/validation/partial";

/** Job postings: CRUD, status lifecycle (draft → open → closed) and the public careers view. */

interface PostingRow {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  department: string | null;
  location: string | null;
  employment_type: string;
  remote: boolean;
  salary_min_minor: string | number | null;
  salary_max_minor: string | number | null;
  salary_currency: string | null;
  salary_period: string | null;
  amount_scale?: number | null;
  description_md: string;
  status: string;
  is_public: boolean;
  form_fields: string;
  stages: string;
  scorecard_criteria: string;
  hiring_manager_id: string | null;
  interviewer_ids: string;
  booking_type_id: string | null;
  offer_template_id: string | null;
  onboarding_template_id: string | null;
  opened_at: string | Date | null;
  closed_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

const COLS = `id, user_id, slug, title, department, location, employment_type, remote, salary_min_minor, salary_max_minor, salary_currency, salary_period, amount_scale,
  description_md, status, is_public, form_fields, stages, scorecard_criteria, hiring_manager_id, interviewer_ids, booking_type_id, offer_template_id,
  onboarding_template_id, opened_at, closed_at, created_at, updated_at`;

const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

export function parseJsonArray<T>(text: string | null | undefined): T[] {
  if (!text) return [];
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function parseJsonObject(text: string | null | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const num = (v: string | number | null) => (v === null || v === undefined ? null : Number(v));
/** Salaries are in the currency's own minor units; rows from before that are converted on read. */
const salary = (v: string | number | null, r: { salary_currency: string | null; amount_scale?: number | null }): number | null => {
  const n = num(v);
  return n === null ? null : storedMinor(n, r.salary_currency, r.amount_scale);
};

export function toPostingDTO(r: PostingRow): PostingDTO {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    department: r.department,
    location: r.location,
    employment_type: (POSTING_EMPLOYMENT_TYPES as readonly string[]).includes(r.employment_type) ? (r.employment_type as PostingEmploymentType) : "full_time",
    remote: Boolean(r.remote),
    salary_min_minor: salary(r.salary_min_minor, r),
    salary_max_minor: salary(r.salary_max_minor, r),
    salary_currency: r.salary_currency,
    salary_period: (SALARY_PERIODS as readonly string[]).includes(String(r.salary_period)) ? (r.salary_period as SalaryPeriod) : null,
    description_md: r.description_md ?? "",
    status: (POSTING_STATUSES as readonly string[]).includes(r.status) ? (r.status as PostingStatus) : "draft",
    is_public: Boolean(r.is_public),
    form_fields: normalizeFormFields(parseJsonArray<FormField>(r.form_fields)),
    stages: normalizeStages(parseJsonArray<Stage>(r.stages)),
    scorecard_criteria: normalizeCriteria(parseJsonArray<Criterion>(r.scorecard_criteria)),
    hiring_manager_id: r.hiring_manager_id,
    interviewer_ids: parseJsonArray<string>(r.interviewer_ids).filter((x): x is string => typeof x === "string"),
    booking_type_id: r.booking_type_id,
    offer_template_id: r.offer_template_id,
    onboarding_template_id: r.onboarding_template_id,
    opened_at: iso(r.opened_at),
    closed_at: iso(r.closed_at),
    created_at: iso(r.created_at) as string,
    updated_at: iso(r.updated_at) as string,
  };
}

export function toPublicPosting(p: PostingDTO): PublicPostingDTO {
  return {
    slug: p.slug,
    title: p.title,
    department: p.department,
    location: p.location,
    employment_type: p.employment_type,
    remote: p.remote,
    salary_min_minor: p.salary_min_minor,
    salary_max_minor: p.salary_max_minor,
    salary_currency: p.salary_currency,
    salary_period: p.salary_period,
    description_md: p.description_md,
    form_fields: p.form_fields,
    opened_at: p.opened_at,
  };
}

const LabelKey = z.object({ key: z.string().trim().max(40).optional(), label: z.string().trim().min(1).max(80) }).strict();
const FormFieldInput = z
  .object({
    key: z.string().trim().max(40).optional(),
    label: z.string().trim().min(1).max(120),
    type: z.enum(FORM_FIELD_TYPES).default("text"),
    required: z.boolean().default(false),
    options: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  })
  .strict();
const Currency = z.string().trim().regex(/^[A-Za-z]{3}$/, "ISO currency").transform((s) => s.toUpperCase());
const Minor = z.number().int().min(0).max(1_000_000_000_00);

export const PostingInputSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,59}$/, "lowercase letters, digits and dashes").optional(),
    department: z.string().trim().max(80).nullable().optional(),
    location: z.string().trim().max(120).nullable().optional(),
    employment_type: z.enum(POSTING_EMPLOYMENT_TYPES).default("full_time"),
    remote: z.boolean().default(false),
    salary_min_minor: Minor.nullable().optional(),
    salary_max_minor: Minor.nullable().optional(),
    salary_currency: Currency.nullable().optional(),
    salary_period: z.enum(SALARY_PERIODS).nullable().optional(),
    description_md: z.string().max(20_000).default(""),
    status: z.enum(POSTING_STATUSES).default("draft"),
    is_public: z.boolean().default(true),
    form_fields: z.array(FormFieldInput).max(20).default([]),
    stages: z.array(LabelKey).max(12).optional(),
    scorecard_criteria: z.array(LabelKey).max(12).optional(),
    hiring_manager_id: z.string().trim().max(100).nullable().optional(),
    interviewer_ids: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    booking_type_id: z.string().trim().max(100).nullable().optional(),
    offer_template_id: z.string().trim().max(100).nullable().optional(),
    onboarding_template_id: z.string().trim().max(100).nullable().optional(),
  })
  .strict();
export type PostingInput = z.infer<typeof PostingInputSchema>;
export const PostingPatchSchema = partialOf(PostingInputSchema).strict();
export type PostingPatch = z.infer<typeof PostingPatchSchema>;

function assertSalary(p: { salary_min_minor?: number | null; salary_max_minor?: number | null; salary_currency?: string | null }): void {
  if (p.salary_min_minor != null && p.salary_max_minor != null && p.salary_max_minor < p.salary_min_minor) throw new RecruitingError(400, "salary_max_minor must be ≥ salary_min_minor");
  if ((p.salary_min_minor != null || p.salary_max_minor != null) && !p.salary_currency) throw new RecruitingError(400, "salary_currency is required with a salary range");
}

async function assertLinks(dataId: string, p: { booking_type_id?: string | null; offer_template_id?: string | null; onboarding_template_id?: string | null }): Promise<void> {
  const checks: Array<[string | null | undefined, string, string]> = [
    [p.booking_type_id, "booking_types", "Booking type not found"],
    [p.offer_template_id, "document_templates", "Offer template not found"],
    [p.onboarding_template_id, "checklist_templates", "Onboarding template not found"],
  ];
  for (const [id, table, msg] of checks) {
    if (!id) continue;
    const row = await queryOne<{ ok: number }>(`SELECT 1 AS ok FROM ${table} WHERE user_id = $1 AND id = $2`, [dataId, id]).catch(() => null);
    if (!row) throw new RecruitingError(404, msg);
  }
}

async function uniqueSlug(dataId: string, base: string, excludeId?: string): Promise<string> {
  const root = slugifyTitle(base);
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? root : `${root.slice(0, 55)}-${i + 1}`;
    const taken = await queryOne<{ id: string }>(`SELECT id FROM job_postings WHERE user_id = $1 AND slug = $2`, [dataId, slug]);
    if (!taken || taken.id === excludeId) return slug;
  }
  return `${root.slice(0, 50)}-${randomUUID().slice(0, 8)}`;
}

export async function listPostings(dataId: string, opts: { status?: PostingStatus | null; withCounts?: boolean } = {}): Promise<PostingDTO[]> {
  const params: unknown[] = [dataId];
  let where = "user_id = $1";
  if (opts.status) {
    params.push(opts.status);
    where += ` AND status = $2`;
  }
  const rows = await query<PostingRow>(`SELECT ${COLS} FROM job_postings WHERE ${where} ORDER BY (status = 'open') DESC, updated_at DESC LIMIT 500`, params);
  const list = rows.map(toPostingDTO);
  if (opts.withCounts && list.length) {
    const counts = await query<{ posting_id: string; stage: string; n: string | number }>(
      `SELECT posting_id, stage, COUNT(*) AS n FROM job_applications WHERE user_id = $1 AND posting_id = ANY($2) GROUP BY posting_id, stage`,
      [dataId, list.map((p) => p.id)]
    );
    for (const p of list) p.counts = Object.fromEntries(counts.filter((c) => c.posting_id === p.id).map((c) => [c.stage, Number(c.n)]));
  }
  return list;
}

export async function getPosting(dataId: string, id: string): Promise<PostingDTO | null> {
  const row = await queryOne<PostingRow>(`SELECT ${COLS} FROM job_postings WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toPostingDTO(row) : null;
}

export async function requirePosting(dataId: string, id: string): Promise<PostingDTO> {
  const p = await getPosting(dataId, id);
  if (!p) throw new RecruitingError(404, "Job posting not found");
  return p;
}

export async function createPosting(dataId: string, input: PostingInput, actorId: string | null): Promise<PostingDTO> {
  assertSalary(input);
  await assertLinks(dataId, input);
  const id = randomUUID();
  const slug = await uniqueSlug(dataId, input.slug ?? input.title);
  const stages = normalizeStages(input.stages);
  const fields = normalizeFormFields(input.form_fields);
  const criteria = normalizeCriteria(input.scorecard_criteria);
  const opened = input.status === "open" ? new Date().toISOString() : null;
  await query(
    `INSERT INTO job_postings (id, user_id, slug, title, department, location, employment_type, remote, salary_min_minor, salary_max_minor, salary_currency, salary_period,
       description_md, status, is_public, form_fields, stages, scorecard_criteria, hiring_manager_id, interviewer_ids, booking_type_id, offer_template_id, onboarding_template_id, created_by, opened_at, amount_scale)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)`,
    [
      id,
      dataId,
      slug,
      input.title,
      input.department ?? null,
      input.location ?? null,
      input.employment_type,
      input.remote,
      input.salary_min_minor ?? null,
      input.salary_max_minor ?? null,
      input.salary_currency ?? null,
      input.salary_period ?? null,
      input.description_md,
      input.status,
      input.is_public,
      JSON.stringify(fields),
      JSON.stringify(stages),
      JSON.stringify(criteria),
      input.hiring_manager_id ?? null,
      JSON.stringify(input.interviewer_ids),
      input.booking_type_id ?? null,
      input.offer_template_id ?? null,
      input.onboarding_template_id ?? null,
      actorId,
      opened,
      minorDigitsFor(input.salary_currency ?? "USD"),
    ]
  );
  void recordAudit({ dataId, userId: actorId }, { action: "job_posting.created", entity: "job_posting", entityId: id, after: { title: input.title, status: input.status } });
  return requirePosting(dataId, id);
}

export async function updatePosting(dataId: string, id: string, patch: PostingPatch, actorId: string | null): Promise<PostingDTO> {
  const existing = await requirePosting(dataId, id);
  const next = { ...existing, ...patch };
  assertSalary(next);
  await assertLinks(dataId, patch);
  if (patch.stages) {
    // A stage that still holds applications cannot be dropped.
    const keys = new Set(normalizeStages(patch.stages).map((s) => s.key));
    const used = await query<{ stage: string }>(`SELECT DISTINCT stage FROM job_applications WHERE user_id = $1 AND posting_id = $2`, [dataId, id]);
    const orphan = used.map((u) => u.stage).filter((s) => !keys.has(s));
    if (orphan.length) throw new RecruitingError(409, `Move applications out of: ${orphan.join(", ")} before removing those stages`);
  }
  const slug = patch.slug && patch.slug !== existing.slug ? await uniqueSlug(dataId, patch.slug, id) : existing.slug;
  const statusChanged = patch.status && patch.status !== existing.status;
  await query(
    `UPDATE job_postings SET slug = $3, title = $4, department = $5, location = $6, employment_type = $7, remote = $8, salary_min_minor = $9, salary_max_minor = $10,
        salary_currency = $11, salary_period = $12, description_md = $13, status = $14, is_public = $15, form_fields = $16, stages = $17, scorecard_criteria = $18,
        hiring_manager_id = $19, interviewer_ids = $20, booking_type_id = $21, offer_template_id = $22, onboarding_template_id = $23, amount_scale = $24,
        opened_at = CASE WHEN $14 = 'open' AND opened_at IS NULL THEN NOW() ELSE opened_at END,
        closed_at = CASE WHEN $14 = 'closed' THEN COALESCE(closed_at, NOW()) WHEN $14 = 'open' THEN NULL ELSE closed_at END,
        updated_at = NOW()
      WHERE user_id = $1 AND id = $2`,
    [
      dataId,
      id,
      slug,
      next.title,
      next.department ?? null,
      next.location ?? null,
      next.employment_type,
      next.remote,
      next.salary_min_minor ?? null,
      next.salary_max_minor ?? null,
      next.salary_currency ?? null,
      next.salary_period ?? null,
      next.description_md,
      next.status,
      next.is_public,
      JSON.stringify(patch.form_fields ? normalizeFormFields(patch.form_fields) : existing.form_fields),
      JSON.stringify(patch.stages ? normalizeStages(patch.stages) : existing.stages),
      JSON.stringify(patch.scorecard_criteria ? normalizeCriteria(patch.scorecard_criteria) : existing.scorecard_criteria),
      next.hiring_manager_id ?? null,
      JSON.stringify(next.interviewer_ids),
      next.booking_type_id ?? null,
      next.offer_template_id ?? null,
      next.onboarding_template_id ?? null,
      minorDigitsFor(next.salary_currency ?? "USD"),
    ]
  );
  void recordAudit({ dataId, userId: actorId }, { action: statusChanged ? `job_posting.${patch.status}` : "job_posting.updated", entity: "job_posting", entityId: id, after: { fields: Object.keys(patch) } });
  return requirePosting(dataId, id);
}

/** Delete only drafts with no applications; anything else is closed instead. */
export async function deletePosting(dataId: string, id: string, actorId: string | null): Promise<{ deleted: boolean; closed: boolean }> {
  const p = await requirePosting(dataId, id);
  const apps = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM job_applications WHERE user_id = $1 AND posting_id = $2`, [dataId, id]);
  if (p.status === "draft" && Number(apps?.n ?? 0) === 0) {
    await query(`DELETE FROM job_postings WHERE user_id = $1 AND id = $2`, [dataId, id]);
    void recordAudit({ dataId, userId: actorId }, { action: "job_posting.deleted", entity: "job_posting", entityId: id });
    return { deleted: true, closed: false };
  }
  await updatePosting(dataId, id, { status: "closed" }, actorId);
  return { deleted: false, closed: true };
}

/* ---------- public careers ---------- */

export async function listPublicPostings(dataId: string): Promise<PublicPostingDTO[]> {
  const rows = await query<PostingRow>(`SELECT ${COLS} FROM job_postings WHERE user_id = $1 AND status = 'open' AND is_public = TRUE ORDER BY opened_at DESC NULLS LAST, created_at DESC LIMIT 200`, [dataId]);
  return rows.map((r) => toPublicPosting(toPostingDTO(r)));
}

/** Open + public posting by slug (null otherwise — closed/draft/private postings are not applyable). */
export async function getOpenPostingBySlug(dataId: string, slug: string): Promise<PostingDTO | null> {
  const row = await queryOne<PostingRow>(`SELECT ${COLS} FROM job_postings WHERE user_id = $1 AND slug = $2 AND status = 'open' AND is_public = TRUE`, [dataId, slug.slice(0, 60)]);
  return row ? toPostingDTO(row) : null;
}

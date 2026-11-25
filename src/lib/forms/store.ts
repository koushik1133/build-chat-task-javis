import { randomUUID } from "crypto";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { orgIdsBelong } from "@/lib/sales/refs";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { FormError } from "./errors";
import {
  conversion,
  DefinitionSchema,
  FORM_STATUSES,
  SettingsSchema,
  starterDefinition,
  SUBMISSION_STATUSES,
  type AnswerValue,
  type FileAnswer,
  type FormDefinition,
  type FormDTO,
  type FormInput,
  type FormPatch,
  type FormSettings,
  type FormStats,
  type FormStatus,
  type SubmissionDTO,
  type SubmissionStatus,
} from "./types";

/** Forms, their submissions list and daily counters. Everything is keyed by the org data id. */

interface FormRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  definition: string;
  settings: string;
  created_at: string | Date;
  updated_at: string | Date;
}

const COLS = "id, name, slug, status, definition, settings, created_at, updated_at";
const iso = (v: string | Date) => new Date(v).toISOString();
const MAX_FORMS = 200;

function parseJson(raw: string | null | undefined): unknown {
  try {
    return JSON.parse(raw || "{}") as unknown;
  } catch {
    return {};
  }
}

export function parseRecord(raw: string | null | undefined): Record<string, unknown> {
  const v = parseJson(raw);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function parseDefinition(raw: string | null): FormDefinition {
  const r = DefinitionSchema.safeParse(parseJson(raw));
  return r.success ? r.data : starterDefinition();
}

export function parseSettings(raw: string | null): FormSettings {
  const r = SettingsSchema.safeParse(parseJson(raw));
  return r.success ? r.data : SettingsSchema.parse({});
}

const NO_STATS: FormStats = { views: 0, starts: 0, submissions: 0, conversion_pct: null };

async function statsFor(dataId: string, ids: string[]): Promise<Map<string, FormStats>> {
  const out = new Map<string, FormStats>();
  if (ids.length === 0) return out;
  const rows = await query<{ form_id: string; views: string; starts: string; submissions: string }>(
    `SELECT form_id, SUM(views) AS views, SUM(starts) AS starts, SUM(submissions) AS submissions FROM form_stats WHERE user_id = $1 AND form_id = ANY($2) GROUP BY form_id`,
    [dataId, ids]
  );
  for (const r of rows) {
    const views = Number(r.views);
    const submissions = Number(r.submissions);
    out.set(r.form_id, { views, starts: Number(r.starts), submissions, conversion_pct: conversion(views, submissions) });
  }
  return out;
}

function toDTO(r: FormRow, stats?: FormStats): FormDTO {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    status: (FORM_STATUSES as readonly string[]).includes(r.status) ? (r.status as FormStatus) : "draft",
    definition: parseDefinition(r.definition),
    settings: parseSettings(r.settings),
    stats: stats ?? NO_STATS,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export async function listForms(dataId: string, opts: { status?: FormStatus | null; limit?: number; cursor?: Cursor | null } = {}): Promise<FormDTO[]> {
  const params: unknown[] = [dataId];
  let where = "user_id = $1";
  if (opts.status) {
    params.push(opts.status);
    where += ` AND status = $${params.length}`;
  }
  where += keysetClause(opts.cursor ?? null, params);
  params.push(Math.min(Math.max(opts.limit ?? MAX_FORMS, 1), 501));
  const rows = await query<FormRow>(`SELECT ${COLS} FROM forms WHERE ${where} ORDER BY ${keysetOrder()} LIMIT $${params.length}`, params);
  const stats = await statsFor(dataId, rows.map((r) => r.id));
  return rows.map((r) => toDTO(r, stats.get(r.id)));
}

export async function getForm(dataId: string, id: string): Promise<FormDTO | null> {
  const row = await queryOne<FormRow>(`SELECT ${COLS} FROM forms WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!row) return null;
  return toDTO(row, (await statsFor(dataId, [id])).get(id));
}

/** What an API key sees: the form without its follow-up settings. */
export function withoutSettings(f: FormDTO): Omit<FormDTO, "settings"> {
  const out: Partial<FormDTO> = { ...f };
  delete out.settings;
  return out as Omit<FormDTO, "settings">;
}

export async function requireForm(dataId: string, id: string): Promise<FormDTO> {
  const f = await getForm(dataId, id);
  if (!f) throw new FormError(404, "Form not found");
  return f;
}

export async function getPublishedForm(dataId: string, slug: string): Promise<FormDTO | null> {
  const row = await queryOne<FormRow>(`SELECT ${COLS} FROM forms WHERE user_id = $1 AND slug = $2 AND status = 'published'`, [dataId, slug.toLowerCase().slice(0, 60)]);
  return row ? toDTO(row) : null;
}

function slugify(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-+|-+$)/g, "").slice(0, 50).replace(/-+$/, "") || "form";
}

/** Every id a form's follow-up names must belong to this org. */
async function assertSettings(dataId: string, s: FormSettings): Promise<void> {
  const a = s.actions;
  const problem = await orgIdsBelong(dataId, {
    bookingTypeSlug: a.booking_type,
    memberId: a.task?.assignee_id,
    sequenceId: a.sequence_id,
    pipelineId: a.deal?.pipeline_id,
    stageId: a.deal?.stage_id,
  });
  if (problem) throw new FormError(400, problem);
}

export async function createForm(dataId: string, input: FormInput, actorId: string | null): Promise<FormDTO> {
  await assertSettings(dataId, input.settings);
  const count = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM forms WHERE user_id = $1`, [dataId]);
  if (Number(count?.n ?? 0) >= MAX_FORMS) throw new FormError(409, `A workspace can have ${MAX_FORMS} forms at most`);
  const base = input.slug ?? slugify(input.name);
  for (let i = 0; i < 8; i++) {
    const slug = i === 0 ? base : `${base.slice(0, 50)}-${randomUUID().slice(0, 4)}`;
    const id = randomUUID();
    const row = await queryOne<FormRow>(
      `INSERT INTO forms (id, user_id, name, slug, status, definition, settings, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_id, slug) DO NOTHING RETURNING ${COLS}`,
      [id, dataId, input.name, slug, input.status, JSON.stringify(input.definition), JSON.stringify(input.settings), actorId]
    );
    if (row) return toDTO(row);
    if (input.slug) throw new FormError(409, "That link name is already used by another form");
  }
  throw new FormError(409, "Could not find a free link name");
}

export async function updateForm(dataId: string, id: string, patch: FormPatch): Promise<FormDTO> {
  if (patch.settings) await assertSettings(dataId, patch.settings);
  const sets = ["updated_at = NOW()"];
  const params: unknown[] = [dataId, id];
  const push = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.name !== undefined) push("name", patch.name);
  if (patch.definition !== undefined) push("definition", JSON.stringify(patch.definition));
  if (patch.settings !== undefined) push("settings", JSON.stringify(patch.settings));
  if (patch.status !== undefined) push("status", patch.status);
  const row = await withRetry(() => queryOne<{ id: string }>(`UPDATE forms SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 RETURNING id`, params));
  if (!row) throw new FormError(404, "Form not found");
  return requireForm(dataId, id);
}

/** Only a form nobody has answered can be removed; others are archived so the answers keep their questions. */
export async function deleteForm(dataId: string, id: string): Promise<"deleted" | "archived"> {
  await requireForm(dataId, id);
  const used = await queryOne<{ id: string }>(`SELECT id FROM form_submissions WHERE user_id = $1 AND form_id = $2 LIMIT 1`, [dataId, id]);
  if (used) {
    await query(`UPDATE forms SET status = 'archived', updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id]);
    return "archived";
  }
  await query(`DELETE FROM form_stats WHERE user_id = $1 AND form_id = $2`, [dataId, id]);
  await query(`DELETE FROM forms WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return "deleted";
}

/* ---------- counters ---------- */

export type StatKind = "views" | "starts" | "submissions";
const STAT_SQL: Record<StatKind, string> = {
  views: `INSERT INTO form_stats (user_id, form_id, day, views) VALUES ($1, $2, $3, 1) ON CONFLICT (form_id, day) DO UPDATE SET views = form_stats.views + 1`,
  starts: `INSERT INTO form_stats (user_id, form_id, day, starts) VALUES ($1, $2, $3, 1) ON CONFLICT (form_id, day) DO UPDATE SET starts = form_stats.starts + 1`,
  submissions: `INSERT INTO form_stats (user_id, form_id, day, submissions) VALUES ($1, $2, $3, 1) ON CONFLICT (form_id, day) DO UPDATE SET submissions = form_stats.submissions + 1`,
};

/** Counters are never worth failing a page or a submission over. */
export async function bumpStat(dataId: string, formId: string, kind: StatKind): Promise<void> {
  await withRetry(() => query(STAT_SQL[kind], [dataId, formId, new Date().toISOString().slice(0, 10)])).catch((err: unknown) => console.warn("[forms] counter not updated:", err instanceof Error ? err.message : err));
}

export async function dailyStats(dataId: string, formId: string, days = 30): Promise<Array<{ day: string; views: number; starts: number; submissions: number }>> {
  const from = new Date(Date.now() - Math.min(Math.max(days, 1), 365) * 86_400_000).toISOString().slice(0, 10);
  const rows = await query<{ day: string; views: number; starts: number; submissions: number }>(`SELECT day, views, starts, submissions FROM form_stats WHERE user_id = $1 AND form_id = $2 AND day >= $3 ORDER BY day ASC`, [dataId, formId, from]);
  return rows.map((r) => ({ day: r.day, views: Number(r.views), starts: Number(r.starts), submissions: Number(r.submissions) }));
}

/* ---------- submissions ---------- */

export interface SubmissionRow {
  id: string;
  form_id: string;
  contact_id: string | null;
  contact_name: string | null;
  contact_created: boolean;
  email: string | null;
  answers: string;
  utm: string;
  status: string;
  actions_status: string;
  result: string;
  created_at: string | Date;
}

const SUB_COLS = `s.id, s.form_id, s.contact_id, c.full_name AS contact_name, s.contact_created, s.email, s.answers, s.utm, s.status, s.actions_status, s.result, s.created_at`;
const SUB_FROM = `form_submissions s LEFT JOIN crm_contacts c ON c.id = s.contact_id AND c.user_id = s.user_id AND c.deleted_at IS NULL`;

function isAnswer(v: unknown): v is AnswerValue {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" || (Array.isArray(v) && v.every((x) => typeof x === "string"));
}

export function toSubmissionDTO(r: SubmissionRow): SubmissionDTO {
  const raw = parseRecord(r.answers);
  const answers = Object.fromEntries(Object.entries(raw).filter((e): e is [string, AnswerValue] => isAnswer(e[1])));
  const files: Record<string, FileAnswer> = {};
  for (const [k, v] of Object.entries(raw)) {
    const f = v as { attachment_id?: unknown; name?: unknown } | null;
    if (f && typeof f === "object" && typeof f.attachment_id === "string") files[k] = { attachment_id: f.attachment_id, name: typeof f.name === "string" ? f.name : "file" };
  }
  const utm = Object.fromEntries(Object.entries(parseRecord(r.utm)).filter((e): e is [string, string] => typeof e[1] === "string"));
  const result: SubmissionDTO["result"] = {};
  for (const [k, v] of Object.entries(parseRecord(r.result))) {
    const o = v as { state?: unknown; id?: unknown } | null;
    if (o && typeof o === "object" && typeof o.state === "string") result[k] = { state: o.state, id: typeof o.id === "string" ? o.id : null };
  }
  return {
    id: r.id,
    form_id: r.form_id,
    contact_id: r.contact_id,
    contact_name: r.contact_name,
    contact_created: Boolean(r.contact_created),
    email: r.email,
    answers,
    files,
    utm,
    status: (SUBMISSION_STATUSES as readonly string[]).includes(r.status) ? (r.status as SubmissionStatus) : "new",
    actions_status: r.actions_status,
    result,
    created_at: iso(r.created_at),
  };
}

export async function listSubmissions(dataId: string, opts: { form_id?: string | null; status?: SubmissionStatus | null; contact_id?: string | null; limit?: number; cursor?: Cursor | null } = {}): Promise<SubmissionDTO[]> {
  const params: unknown[] = [dataId];
  const where = ["s.user_id = $1"];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (opts.form_id) add("s.form_id = ?", opts.form_id);
  if (opts.status) add("s.status = ?", opts.status);
  if (opts.contact_id) add("s.contact_id = ?", opts.contact_id);
  const keyset = keysetClause(opts.cursor ?? null, params, { alias: "s." });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 5001));
  const rows = await query<SubmissionRow>(`SELECT ${SUB_COLS} FROM ${SUB_FROM} WHERE ${where.join(" AND ")}${keyset} ORDER BY ${keysetOrder("s.")} LIMIT $${params.length}`, params);
  return rows.map(toSubmissionDTO);
}

export async function getSubmission(dataId: string, id: string): Promise<SubmissionDTO | null> {
  const row = await queryOne<SubmissionRow>(`SELECT ${SUB_COLS} FROM ${SUB_FROM} WHERE s.user_id = $1 AND s.id = $2`, [dataId, id]);
  return row ? toSubmissionDTO(row) : null;
}

export async function setSubmissionStatus(dataId: string, id: string, status: SubmissionStatus): Promise<SubmissionDTO> {
  const row = await queryOne<{ id: string }>(`UPDATE form_submissions SET status = $3 WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id, status]);
  const dto = row ? await getSubmission(dataId, id) : null;
  if (!dto) throw new FormError(404, "Submission not found");
  return dto;
}

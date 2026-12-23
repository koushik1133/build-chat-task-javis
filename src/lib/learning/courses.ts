import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { likeContains } from "@/lib/like";
import { LearningError, notFound } from "./errors";
import {
  COURSE_STATUSES,
  COURSE_VISIBILITIES,
  LESSON_KINDS,
  parseJsonArray,
  parseVideoUrl,
  pick,
  slugifyCourse,
  type CourseOutline,
  type CourseStatus,
  type CourseVisibility,
  type LessonKind,
} from "./pure";

/** Courses, sections and lessons: rows, DTOs and staff CRUD. Every query is keyed by the org data id. */

export interface CourseRow {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  summary: string | null;
  description_md: string | null;
  cover_attachment_id: string | null;
  status: string;
  visibility: string;
  product_id: string | null;
  membership_plan_ids: string | null;
  allow_self_enroll: boolean;
  certificate_enabled: boolean;
  certificate_title: string | null;
  level: string | null;
  sort: number;
  published_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
  price_minor?: string | number | null;
  price_currency?: string | null;
  price_tax_bp?: string | number | null;
}

export const COURSE_COLS =
  "c.id, c.user_id, c.slug, c.title, c.summary, c.description_md, c.cover_attachment_id, c.status, c.visibility, c.product_id, c.membership_plan_ids, c.allow_self_enroll, c.certificate_enabled, c.certificate_title, c.level, c.sort, c.published_at, c.created_at, c.updated_at, p.unit_price_minor AS price_minor, p.currency AS price_currency, p.tax_rate_bp AS price_tax_bp";
export const COURSE_FROM = "courses c LEFT JOIN products p ON p.id = c.product_id AND p.user_id = c.user_id";

export interface CourseDTO {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  description_md: string | null;
  cover_attachment_id: string | null;
  status: CourseStatus;
  visibility: CourseVisibility;
  product_id: string | null;
  price: { amount_minor: number; currency: string } | null;
  membership_plan_ids: string[];
  allow_self_enroll: boolean;
  certificate_enabled: boolean;
  certificate_title: string | null;
  level: string | null;
  sort: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

const iso = (v: string | Date | null): string | null => (v === null || v === undefined ? null : new Date(v).toISOString());

export function toCourseDTO(r: CourseRow): CourseDTO {
  const hasPrice = r.product_id && r.price_minor !== null && r.price_minor !== undefined && r.price_currency;
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    summary: r.summary,
    description_md: r.description_md,
    cover_attachment_id: r.cover_attachment_id,
    status: pick(COURSE_STATUSES, r.status, "draft"),
    visibility: pick(COURSE_VISIBILITIES, r.visibility, "public"),
    product_id: r.product_id,
    price: hasPrice ? { amount_minor: Number(r.price_minor), currency: String(r.price_currency) } : null,
    membership_plan_ids: parseJsonArray(r.membership_plan_ids),
    allow_self_enroll: Boolean(r.allow_self_enroll),
    certificate_enabled: Boolean(r.certificate_enabled),
    certificate_title: r.certificate_title,
    level: r.level,
    sort: Number(r.sort) || 0,
    published_at: iso(r.published_at),
    created_at: new Date(r.created_at).toISOString(),
    updated_at: new Date(r.updated_at).toISOString(),
  };
}

export interface LessonRow {
  id: string;
  user_id: string;
  course_id: string;
  section_id: string;
  title: string;
  kind: string;
  body_md: string | null;
  video_url: string | null;
  attachment_id: string | null;
  duration_min: number;
  drip_days: number;
  is_preview: boolean;
  sort: number;
}
export const LESSON_COLS = "id, user_id, course_id, section_id, title, kind, body_md, video_url, attachment_id, duration_min, drip_days, is_preview, sort";

export interface LessonDTO {
  id: string;
  section_id: string;
  title: string;
  kind: LessonKind;
  body_md: string | null;
  video_url: string | null;
  attachment_id: string | null;
  duration_min: number;
  drip_days: number;
  is_preview: boolean;
  sort: number;
}

export function toLessonDTO(r: LessonRow): LessonDTO {
  return {
    id: r.id,
    section_id: r.section_id,
    title: r.title,
    kind: pick(LESSON_KINDS, r.kind, "text"),
    body_md: r.body_md,
    video_url: r.video_url,
    attachment_id: r.attachment_id,
    duration_min: Number(r.duration_min) || 0,
    drip_days: Number(r.drip_days) || 0,
    is_preview: Boolean(r.is_preview),
    sort: Number(r.sort) || 0,
  };
}

export interface SectionDTO {
  id: string;
  title: string;
  sort: number;
  lessons: LessonDTO[];
}

/* ─── Schemas ─────────────────────────────────────────────────────────── */

const Slug = z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/, "Use lowercase letters, numbers and dashes");
const PlanIds = z.array(z.string().min(1).max(100)).max(20);

const OutlineSchema = z
  .object({
    sections: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(160),
          lessons: z.array(z.object({ title: z.string().trim().min(1).max(160), kind: z.enum(LESSON_KINDS).optional(), summary: z.string().max(600).optional(), duration_min: z.number().int().min(0).max(600).optional() }).strict()).max(15),
        }).strict()
      )
      .max(12),
  })
  .strict();

const CourseFields = {
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().max(600).nullable().optional(),
  description_md: z.string().max(40_000).nullable().optional(),
  visibility: z.enum(COURSE_VISIBILITIES).optional(),
  membership_plan_ids: PlanIds.optional(),
  allow_self_enroll: z.boolean().optional(),
  certificate_enabled: z.boolean().optional(),
  certificate_title: z.string().trim().max(160).nullable().optional(),
  level: z.string().trim().max(40).nullable().optional(),
  product_id: z.string().min(1).max(100).nullable().optional(),
  cover_attachment_id: z.string().min(1).max(100).nullable().optional(),
  sort: z.number().int().min(-100_000).max(100_000).optional(),
};

export const CourseInputSchema = z.object({ ...CourseFields, slug: Slug.optional(), outline: OutlineSchema.optional() }).strict();
export type CourseInput = z.infer<typeof CourseInputSchema>;
export const CoursePatchSchema = z.object({ ...CourseFields, title: CourseFields.title.optional(), status: z.enum(COURSE_STATUSES).optional() }).strict();
export type CoursePatch = z.infer<typeof CoursePatchSchema>;

/* ─── Reads ───────────────────────────────────────────────────────────── */

export async function getCourse(dataId: string, id: string): Promise<CourseDTO | null> {
  const r = await queryOne<CourseRow>(`SELECT ${COURSE_COLS} FROM ${COURSE_FROM} WHERE c.user_id = $1 AND c.id = $2`, [dataId, id]);
  return r ? toCourseDTO(r) : null;
}

export async function getCourseBySlug(dataId: string, slug: string): Promise<CourseDTO | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const r = await queryOne<CourseRow>(`SELECT ${COURSE_COLS} FROM ${COURSE_FROM} WHERE c.user_id = $1 AND c.slug = $2`, [dataId, slug]);
  return r ? toCourseDTO(r) : null;
}

export async function mustGetCourse(dataId: string, id: string): Promise<CourseDTO> {
  const c = await getCourse(dataId, id);
  if (!c) throw notFound();
  return c;
}

export interface CourseListItem extends CourseDTO {
  lessons: number;
  enrolled: number;
  completed: number;
}

export async function listCourses(dataId: string, opts: { status?: CourseStatus | null; q?: string | null; limit?: number } = {}): Promise<CourseListItem[]> {
  const params: unknown[] = [dataId];
  let where = "c.user_id = $1";
  if (opts.status) {
    params.push(opts.status);
    where += ` AND c.status = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim().toLowerCase().slice(0, 100)));
    where += ` AND lower(c.title) LIKE $${params.length}`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  const rows = await query<CourseRow>(`SELECT ${COURSE_COLS} FROM ${COURSE_FROM} WHERE ${where} ORDER BY c.sort ASC, c.created_at DESC LIMIT $${params.length}`, params);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [lessonCounts, enrolCounts] = await Promise.all([
    query<{ course_id: string; n: string }>(`SELECT course_id, COUNT(*)::text AS n FROM lessons WHERE user_id = $1 AND course_id = ANY($2::text[]) GROUP BY course_id`, [dataId, ids]),
    query<{ course_id: string; status: string; n: string }>(`SELECT course_id, status, COUNT(*)::text AS n FROM course_enrollments WHERE user_id = $1 AND course_id = ANY($2::text[]) GROUP BY course_id, status`, [dataId, ids]),
  ]);
  const lc = new Map(lessonCounts.map((r) => [r.course_id, Number(r.n)]));
  return rows.map((r) => {
    const mine = enrolCounts.filter((e) => e.course_id === r.id);
    return {
      ...toCourseDTO(r),
      lessons: lc.get(r.id) ?? 0,
      enrolled: mine.filter((e) => e.status !== "revoked").reduce((s, e) => s + Number(e.n), 0),
      completed: mine.filter((e) => e.status === "completed").reduce((s, e) => s + Number(e.n), 0),
    };
  });
}

/** Ordered lessons of a course (section order, then lesson order). */
export async function orderedLessons(dataId: string, courseId: string): Promise<LessonDTO[]> {
  const rows = await query<LessonRow & { section_sort: number }>(
    `SELECT l.id, l.user_id, l.course_id, l.section_id, l.title, l.kind, l.body_md, l.video_url, l.attachment_id, l.duration_min, l.drip_days, l.is_preview, l.sort, s.sort AS section_sort
       FROM lessons l JOIN course_sections s ON s.id = l.section_id AND s.user_id = l.user_id
      WHERE l.user_id = $1 AND l.course_id = $2
      ORDER BY s.sort ASC, s.created_at ASC, l.sort ASC, l.created_at ASC`,
    [dataId, courseId]
  );
  return rows.map(toLessonDTO);
}

export async function courseSections(dataId: string, courseId: string): Promise<SectionDTO[]> {
  const [sections, lessons] = await Promise.all([
    query<{ id: string; title: string; sort: number }>(`SELECT id, title, sort FROM course_sections WHERE user_id = $1 AND course_id = $2 ORDER BY sort ASC, created_at ASC`, [dataId, courseId]),
    orderedLessons(dataId, courseId),
  ]);
  return sections.map((s) => ({ id: s.id, title: s.title, sort: Number(s.sort) || 0, lessons: lessons.filter((l) => l.section_id === s.id) }));
}

/* ─── Writes ──────────────────────────────────────────────────────────── */

async function uniqueSlug(dataId: string, base: string, exceptId?: string): Promise<string> {
  const root = slugifyCourse(base);
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? root : `${root.slice(0, 55)}-${i + 1}`;
    const hit = await queryOne<{ id: string }>(`SELECT id FROM courses WHERE user_id = $1 AND slug = $2`, [dataId, candidate]);
    if (!hit || hit.id === exceptId) return candidate;
  }
  return `${root.slice(0, 50)}-${randomUUID().slice(0, 6)}`;
}

async function assertProduct(dataId: string, productId: string | null | undefined): Promise<void> {
  if (!productId) return;
  const p = await queryOne<{ id: string }>(`SELECT id FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [productId, dataId]);
  if (!p) throw new LearningError(400, "invalid_product", "Product not found");
}

async function assertPlans(dataId: string, ids: readonly string[] | undefined): Promise<void> {
  if (!ids || ids.length === 0) return;
  const rows = await query<{ id: string }>(`SELECT id FROM membership_plans WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, [...ids]]).catch(() => []);
  if (rows.length !== new Set(ids).size) throw new LearningError(400, "invalid_plan", "Unknown membership plan");
}

async function assertCover(dataId: string, courseId: string, attachmentId: string | null | undefined): Promise<void> {
  if (!attachmentId) return;
  const a = await queryOne<{ content_type: string }>(
    `SELECT content_type FROM attachments WHERE id = $1 AND user_id = $2 AND entity_kind = 'course' AND entity_id = $3 AND deleted_at IS NULL`,
    [attachmentId, dataId, courseId]
  ).catch(() => null);
  if (!a || !a.content_type.startsWith("image/")) throw new LearningError(400, "invalid_cover", "Cover must be an image uploaded to this course");
}

export async function createCourse(dataId: string, input: CourseInput, actorId?: string | null): Promise<CourseDTO> {
  await Promise.all([assertProduct(dataId, input.product_id), assertPlans(dataId, input.membership_plan_ids)]);
  const id = randomUUID();
  const slug = await uniqueSlug(dataId, input.slug || input.title);
  await query(
    `INSERT INTO courses (id, user_id, slug, title, summary, description_md, status, visibility, product_id, membership_plan_ids, allow_self_enroll, certificate_enabled, certificate_title, level, sort, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      id, dataId, slug, input.title, input.summary ?? null, input.description_md ?? null, input.visibility ?? "public", input.product_id ?? null,
      JSON.stringify(input.membership_plan_ids ?? []), input.allow_self_enroll ?? true, input.certificate_enabled ?? true, input.certificate_title ?? null, input.level ?? null, input.sort ?? 0, actorId ?? null,
    ]
  );
  if (input.outline) await importOutline(dataId, id, { title: input.title, summary: input.summary ?? "", sections: input.outline.sections.map((s) => ({ title: s.title, lessons: s.lessons.map((l) => ({ ...l, kind: l.kind ?? "text" })) })) });
  return mustGetCourse(dataId, id);
}

/** Append an outline's sections + lessons (summaries become the lesson body). */
export async function importOutline(dataId: string, courseId: string, outline: CourseOutline): Promise<void> {
  const base = await queryOne<{ n: string }>(`SELECT COALESCE(MAX(sort), -1)::text AS n FROM course_sections WHERE user_id = $1 AND course_id = $2`, [dataId, courseId]);
  let sort = Number(base?.n ?? -1) + 1;
  for (const s of outline.sections.slice(0, 12)) {
    const sid = randomUUID();
    await query(`INSERT INTO course_sections (id, user_id, course_id, title, sort) VALUES ($1, $2, $3, $4, $5)`, [sid, dataId, courseId, s.title.slice(0, 160), sort++]);
    let ls = 0;
    for (const l of s.lessons.slice(0, 15)) {
      const lid = randomUUID();
      await query(
        `INSERT INTO lessons (id, user_id, course_id, section_id, title, kind, body_md, duration_min, drip_days, is_preview, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, FALSE, $9)`,
        [lid, dataId, courseId, sid, l.title.slice(0, 160), l.kind, l.summary ?? null, l.duration_min ?? 0, ls++]
      );
      if (l.kind === "quiz") await ensureQuiz(dataId, courseId, lid);
    }
  }
}

export async function ensureQuiz(dataId: string, courseId: string, lessonId: string): Promise<string> {
  const existing = await queryOne<{ id: string }>(`SELECT id FROM quizzes WHERE user_id = $1 AND lesson_id = $2`, [dataId, lessonId]);
  if (existing) return existing.id;
  const id = randomUUID();
  const ins = await query<{ id: string }>(
    `INSERT INTO quizzes (id, user_id, course_id, lesson_id, pass_pct, attempts_limit, randomize) VALUES ($1, $2, $3, $4, 70, NULL, FALSE) ON CONFLICT (user_id, lesson_id) DO NOTHING RETURNING id`,
    [id, dataId, courseId, lessonId]
  );
  if (ins[0]) return ins[0].id;
  const again = await queryOne<{ id: string }>(`SELECT id FROM quizzes WHERE user_id = $1 AND lesson_id = $2`, [dataId, lessonId]);
  if (!again) throw new Error("quiz create failed");
  return again.id;
}

/** Publishing rules: at least one lesson, every quiz has questions, every video/file lesson has its media. */
export async function publishProblems(dataId: string, courseId: string): Promise<string[]> {
  const lessons = await orderedLessons(dataId, courseId);
  const problems: string[] = [];
  if (lessons.length === 0) problems.push("Add at least one lesson");
  const quizIds = lessons.filter((l) => l.kind === "quiz").map((l) => l.id);
  if (quizIds.length > 0) {
    const counts = await query<{ lesson_id: string; n: string }>(
      `SELECT q.lesson_id, COUNT(qq.id)::text AS n FROM quizzes q LEFT JOIN quiz_questions qq ON qq.quiz_id = q.id AND qq.user_id = q.user_id WHERE q.user_id = $1 AND q.lesson_id = ANY($2::text[]) GROUP BY q.lesson_id`,
      [dataId, quizIds]
    );
    const byLesson = new Map(counts.map((c) => [c.lesson_id, Number(c.n)]));
    for (const l of lessons.filter((x) => x.kind === "quiz")) if (!byLesson.get(l.id)) problems.push(`Quiz "${l.title}" has no questions`);
  }
  for (const l of lessons) {
    if (l.kind === "video_url" && !parseVideoUrl(l.video_url)) problems.push(`Video lesson "${l.title}" needs a YouTube, Vimeo, Loom or .mp4 link`);
    if (l.kind === "file" && !l.attachment_id) problems.push(`File lesson "${l.title}" needs a file`);
  }
  return problems;
}

export async function updateCourse(dataId: string, id: string, patch: CoursePatch): Promise<CourseDTO> {
  const current = await mustGetCourse(dataId, id);
  await Promise.all([assertProduct(dataId, patch.product_id), assertPlans(dataId, patch.membership_plan_ids), assertCover(dataId, id, patch.cover_attachment_id)]);
  if (patch.status === "published" && current.status !== "published") {
    const problems = await publishProblems(dataId, id);
    if (problems.length > 0) throw new LearningError(422, "not_publishable", problems[0], { problems });
  }
  const sets: string[] = ["updated_at = NOW()"];
  const params: unknown[] = [id, dataId];
  const push = (col: string, v: unknown) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  const simple = ["title", "summary", "description_md", "visibility", "allow_self_enroll", "certificate_enabled", "certificate_title", "level", "product_id", "cover_attachment_id", "sort"] as const;
  for (const k of simple) if (patch[k] !== undefined) push(k, patch[k]);
  if (patch.membership_plan_ids !== undefined) push("membership_plan_ids", JSON.stringify(patch.membership_plan_ids));
  if (patch.status !== undefined) {
    push("status", patch.status);
    if (patch.status === "published" && !current.published_at) sets.push("published_at = NOW()");
  }
  await query(`UPDATE courses SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2`, params);
  return mustGetCourse(dataId, id);
}

/** Lesson ids that belong to a course (for ownership checks in nested writes). */
export async function getLessonRow(dataId: string, lessonId: string): Promise<LessonRow | null> {
  return queryOne<LessonRow>(`SELECT ${LESSON_COLS} FROM lessons WHERE user_id = $1 AND id = $2`, [dataId, lessonId]);
}

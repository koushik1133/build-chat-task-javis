import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { CurrencySchema } from "@/lib/money/items";
import { createProduct } from "@/lib/inventory/products";
import { upsertStorefrontProduct } from "@/lib/storefront/catalog";
import { LearningError, notFound } from "./errors";
import { ensureQuiz, getLessonRow, mustGetCourse, updateCourse } from "./courses";
import { LESSON_KINDS, QUESTION_KINDS, moveInOrder, parseVideoUrl, validateQuestion } from "./pure";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Course builder operations (one discriminated union, one route). Sections and
 * lessons reorder with up/down moves; quizzes are saved whole.
 */

const Id = z.string().min(1).max(100);
const Direction = z.enum(["up", "down"]);

const LessonPatch = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    kind: z.enum(LESSON_KINDS).optional(),
    body_md: z.string().max(60_000).nullable().optional(),
    video_url: z.string().trim().max(2000).nullable().optional(),
    attachment_id: Id.nullable().optional(),
    duration_min: z.number().int().min(0).max(1440).optional(),
    drip_days: z.number().int().min(0).max(730).optional(),
    is_preview: z.boolean().optional(),
    section_id: Id.optional(),
  })
  .strict();

const QuestionInput = z
  .object({
    id: Id.optional(),
    kind: z.enum(QUESTION_KINDS),
    prompt: z.string().trim().min(1).max(2000),
    options: z.array(z.object({ id: z.string().trim().min(1).max(40), text: z.string().trim().min(1).max(500) }).strict()).max(10).default([]),
    correct: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
    points: z.number().int().min(0).max(100).default(1),
    explanation: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

export const BuilderOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_section"), title: z.string().trim().min(1).max(160) }).strict(),
  z.object({ op: z.literal("update_section"), section_id: Id, title: z.string().trim().min(1).max(160) }).strict(),
  z.object({ op: z.literal("delete_section"), section_id: Id }).strict(),
  z.object({ op: z.literal("move_section"), section_id: Id, direction: Direction }).strict(),
  z.object({ op: z.literal("add_lesson"), section_id: Id, title: z.string().trim().min(1).max(160), kind: z.enum(LESSON_KINDS).default("text") }).strict(),
  z.object({ op: z.literal("update_lesson"), lesson_id: Id, patch: LessonPatch }).strict(),
  z.object({ op: z.literal("delete_lesson"), lesson_id: Id }).strict(),
  z.object({ op: z.literal("move_lesson"), lesson_id: Id, direction: Direction }).strict(),
  z
    .object({
      op: z.literal("save_quiz"),
      lesson_id: Id,
      pass_pct: z.number().int().min(0).max(100),
      attempts_limit: z.number().int().min(1).max(100).nullable(),
      randomize: z.boolean(),
      questions: z.array(QuestionInput).max(100),
    })
    .strict(),
  z.object({ op: z.literal("add_cohort"), name: z.string().trim().min(1).max(120), start_date: CalendarDate }).strict(),
  z.object({ op: z.literal("delete_cohort"), cohort_id: Id }).strict(),
  z.object({ op: z.literal("create_product"), amount_minor: z.number().int().min(0).max(100_000_000), currency: CurrencySchema, tax_rate_bp: z.number().int().min(0).max(10_000).default(0) }).strict(),
]);
export type BuilderOp = z.infer<typeof BuilderOpSchema>;

async function section(dataId: string, courseId: string, sectionId: string): Promise<{ id: string }> {
  const s = await queryOne<{ id: string }>(`SELECT id FROM course_sections WHERE user_id = $1 AND course_id = $2 AND id = $3`, [dataId, courseId, sectionId]);
  if (!s) throw notFound("Section");
  return s;
}

async function lessonIn(dataId: string, courseId: string, lessonId: string) {
  const l = await getLessonRow(dataId, lessonId);
  if (!l || l.course_id !== courseId) throw notFound("Lesson");
  return l;
}

async function resort(table: "course_sections" | "lessons", dataId: string, ids: readonly string[]): Promise<void> {
  for (let i = 0; i < ids.length; i++) await query(`UPDATE ${table} SET sort = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, ids[i], i]);
}

async function deleteLessonCascade(dataId: string, lessonIds: readonly string[]): Promise<void> {
  if (lessonIds.length === 0) return;
  const ids = [...lessonIds];
  const quizzes = await query<{ id: string }>(`SELECT id FROM quizzes WHERE user_id = $1 AND lesson_id = ANY($2::text[])`, [dataId, ids]);
  if (quizzes.length > 0) await query(`DELETE FROM quiz_questions WHERE user_id = $1 AND quiz_id = ANY($2::text[])`, [dataId, quizzes.map((q) => q.id)]);
  await query(`DELETE FROM quizzes WHERE user_id = $1 AND lesson_id = ANY($2::text[])`, [dataId, ids]);
  await query(`DELETE FROM lesson_progress WHERE user_id = $1 AND lesson_id = ANY($2::text[])`, [dataId, ids]);
  await query(`DELETE FROM lessons WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, ids]);
}

async function assertLessonFile(dataId: string, lessonId: string, attachmentId: string): Promise<void> {
  const a = await queryOne<{ id: string }>(`SELECT id FROM attachments WHERE id = $1 AND user_id = $2 AND entity_kind = 'lesson' AND entity_id = $3 AND deleted_at IS NULL`, [attachmentId, dataId, lessonId]).catch(() => null);
  if (!a) throw new LearningError(400, "invalid_attachment", "Upload the file to this lesson first");
}

export interface BuilderResult {
  ok: true;
  id?: string;
}

export async function applyBuilderOp(dataId: string, courseId: string, op: BuilderOp, actorId?: string | null): Promise<BuilderResult> {
  const course = await mustGetCourse(dataId, courseId);
  if (course.status === "archived" && op.op !== "delete_cohort") throw new LearningError(409, "archived", "Restore the course before editing it");
  switch (op.op) {
    case "add_section": {
      const id = randomUUID();
      const max = await queryOne<{ n: string }>(`SELECT COALESCE(MAX(sort), -1)::text AS n FROM course_sections WHERE user_id = $1 AND course_id = $2`, [dataId, courseId]);
      await query(`INSERT INTO course_sections (id, user_id, course_id, title, sort) VALUES ($1, $2, $3, $4, $5)`, [id, dataId, courseId, op.title, Number(max?.n ?? -1) + 1]);
      return { ok: true, id };
    }
    case "update_section":
      await section(dataId, courseId, op.section_id);
      await query(`UPDATE course_sections SET title = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, op.section_id, op.title]);
      return { ok: true, id: op.section_id };
    case "delete_section": {
      await section(dataId, courseId, op.section_id);
      const ls = await query<{ id: string }>(`SELECT id FROM lessons WHERE user_id = $1 AND section_id = $2`, [dataId, op.section_id]);
      await deleteLessonCascade(dataId, ls.map((l) => l.id));
      await query(`DELETE FROM course_sections WHERE user_id = $1 AND id = $2`, [dataId, op.section_id]);
      return { ok: true };
    }
    case "move_section": {
      await section(dataId, courseId, op.section_id);
      const all = await query<{ id: string }>(`SELECT id FROM course_sections WHERE user_id = $1 AND course_id = $2 ORDER BY sort ASC, created_at ASC`, [dataId, courseId]);
      await resort("course_sections", dataId, moveInOrder(all.map((s) => s.id), op.section_id, op.direction));
      return { ok: true };
    }
    case "add_lesson": {
      await section(dataId, courseId, op.section_id);
      const id = randomUUID();
      const max = await queryOne<{ n: string }>(`SELECT COALESCE(MAX(sort), -1)::text AS n FROM lessons WHERE user_id = $1 AND section_id = $2`, [dataId, op.section_id]);
      await query(`INSERT INTO lessons (id, user_id, course_id, section_id, title, kind, sort) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, dataId, courseId, op.section_id, op.title, op.kind, Number(max?.n ?? -1) + 1]);
      if (op.kind === "quiz") await ensureQuiz(dataId, courseId, id);
      return { ok: true, id };
    }
    case "update_lesson": {
      const l = await lessonIn(dataId, courseId, op.lesson_id);
      const p = op.patch;
      if (p.video_url && !parseVideoUrl(p.video_url)) throw new LearningError(400, "invalid_video_url", "Use an https YouTube, Vimeo or Loom link, or a direct .mp4 file");
      if (p.attachment_id) await assertLessonFile(dataId, l.id, p.attachment_id);
      if (p.section_id && p.section_id !== l.section_id) await section(dataId, courseId, p.section_id);
      const sets: string[] = ["updated_at = NOW()"];
      const params: unknown[] = [dataId, l.id];
      const push = (col: string, v: unknown) => {
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      };
      const cols = ["title", "kind", "body_md", "video_url", "attachment_id", "duration_min", "drip_days", "is_preview", "section_id"] as const;
      for (const k of cols) if (p[k] !== undefined) push(k, p[k] === "" ? null : p[k]);
      if (p.section_id && p.section_id !== l.section_id) {
        const max = await queryOne<{ n: string }>(`SELECT COALESCE(MAX(sort), -1)::text AS n FROM lessons WHERE user_id = $1 AND section_id = $2`, [dataId, p.section_id]);
        push("sort", Number(max?.n ?? -1) + 1);
      }
      await query(`UPDATE lessons SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2`, params);
      if ((p.kind ?? l.kind) === "quiz") await ensureQuiz(dataId, courseId, l.id);
      return { ok: true, id: l.id };
    }
    case "delete_lesson":
      await lessonIn(dataId, courseId, op.lesson_id);
      await deleteLessonCascade(dataId, [op.lesson_id]);
      return { ok: true };
    case "move_lesson": {
      const l = await lessonIn(dataId, courseId, op.lesson_id);
      const all = await query<{ id: string }>(`SELECT id FROM lessons WHERE user_id = $1 AND section_id = $2 ORDER BY sort ASC, created_at ASC`, [dataId, l.section_id]);
      await resort("lessons", dataId, moveInOrder(all.map((x) => x.id), l.id, op.direction));
      return { ok: true };
    }
    case "save_quiz": {
      const l = await lessonIn(dataId, courseId, op.lesson_id);
      if (l.kind !== "quiz") throw new LearningError(400, "not_a_quiz", "This lesson is not a quiz");
      for (const [i, q] of op.questions.entries()) {
        const problem = validateQuestion({ kind: q.kind, options: q.options, correct: q.correct });
        if (problem) throw new LearningError(400, "invalid_question", `Question ${i + 1}: ${problem}`);
      }
      const quizId = await ensureQuiz(dataId, courseId, l.id);
      await query(`UPDATE quizzes SET pass_pct = $3, attempts_limit = $4, randomize = $5, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, quizId, op.pass_pct, op.attempts_limit, op.randomize]);
      // Keep ids of questions that already belong to this quiz so in-flight attempts still grade.
      const keep = new Set((await query<{ id: string }>(`SELECT id FROM quiz_questions WHERE user_id = $1 AND quiz_id = $2`, [dataId, quizId])).map((r) => r.id));
      await query(`DELETE FROM quiz_questions WHERE user_id = $1 AND quiz_id = $2`, [dataId, quizId]);
      const used = new Set<string>();
      for (const [i, q] of op.questions.entries()) {
        const qid = q.id && keep.has(q.id) && !used.has(q.id) ? q.id : randomUUID();
        used.add(qid);
        const correct = q.kind === "true_false" ? [q.correct[0]?.toLowerCase() === "true" ? "true" : "false"] : q.correct;
        await query(
          `INSERT INTO quiz_questions (id, user_id, quiz_id, kind, prompt, options, correct, points, explanation, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [qid, dataId, quizId, q.kind, q.prompt, JSON.stringify(q.kind === "single" || q.kind === "multi" ? q.options : []), JSON.stringify(correct), q.points, q.explanation ?? null, i]
        );
      }
      return { ok: true, id: quizId };
    }
    case "add_cohort": {
      const id = randomUUID();
      await query(`INSERT INTO course_cohorts (id, user_id, course_id, name, start_date) VALUES ($1, $2, $3, $4, $5)`, [id, dataId, courseId, op.name, op.start_date]);
      return { ok: true, id };
    }
    case "delete_cohort": {
      const c = await queryOne<{ id: string }>(`SELECT id FROM course_cohorts WHERE user_id = $1 AND course_id = $2 AND id = $3`, [dataId, courseId, op.cohort_id]);
      if (!c) throw notFound("Cohort");
      await query(`UPDATE course_enrollments SET cohort_id = NULL, updated_at = NOW() WHERE user_id = $1 AND cohort_id = $2`, [dataId, op.cohort_id]);
      await query(`DELETE FROM course_cohorts WHERE user_id = $1 AND id = $2`, [dataId, op.cohort_id]);
      return { ok: true };
    }
    case "create_product": {
      if (course.product_id) throw new LearningError(409, "has_product", "This course is already linked to a product; change its price in Inventory");
      const product = await createProduct(dataId, { name: course.title.slice(0, 200), sku: null, description: course.summary ?? null, kind: "service", unit: "each", unit_price_minor: op.amount_minor, cost_minor: 0, currency: op.currency, tax_rate_bp: op.tax_rate_bp, track_stock: false, stock_on_hand: 0, reorder_point: 0, active: true }, actorId ?? null);
      await updateCourse(dataId, courseId, { product_id: product.id });
      // Make the course purchasable on the storefront (visible); the landing page links to it.
      await upsertStorefrontProduct(dataId, { product_id: product.id, visible: true, description_md: course.summary ?? null }).catch(() => undefined);
      return { ok: true, id: product.id };
    }
  }
}

export interface QuizStaffDTO {
  id: string;
  lesson_id: string;
  pass_pct: number;
  attempts_limit: number | null;
  randomize: boolean;
  questions: Array<{ id: string; kind: (typeof QUESTION_KINDS)[number]; prompt: string; options: Array<{ id: string; text: string }>; correct: string[]; points: number; explanation: string | null }>;
}

export async function cohortsFor(dataId: string, courseId: string): Promise<Array<{ id: string; name: string; start_date: string }>> {
  const rows = await query<{ id: string; name: string; start_date: string }>(`SELECT id, name, start_date::text AS start_date FROM course_cohorts WHERE user_id = $1 AND course_id = $2 ORDER BY start_date ASC`, [dataId, courseId]);
  return rows.map((r) => ({ ...r, start_date: r.start_date.slice(0, 10) }));
}

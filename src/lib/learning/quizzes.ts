import { query, queryOne } from "@/lib/dsql";
import { parseJsonArray, pick, QUESTION_KINDS, seededShuffle, type GradableQuestion, type QuizOption, type QuestionKind } from "./pure";
import type { QuizStaffDTO } from "./builder";

/** Quiz reads: staff (with answers) and learner (answers stripped, optional seeded order). */

export interface QuizRow {
  id: string;
  user_id: string;
  course_id: string;
  lesson_id: string;
  pass_pct: number;
  attempts_limit: number | null;
  randomize: boolean;
}

interface QuestionRow {
  id: string;
  kind: string;
  prompt: string;
  options: string | null;
  correct: string | null;
  points: number;
  explanation: string | null;
  sort: number;
}

function parseOptions(raw: string | null): QuizOption[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v
      .map((o) => (o && typeof o === "object" ? (o as Record<string, unknown>) : {}))
      .filter((o) => typeof o.id === "string" && typeof o.text === "string")
      .map((o) => ({ id: String(o.id), text: String(o.text) }));
  } catch {
    return [];
  }
}

export async function getQuizForLesson(dataId: string, lessonId: string): Promise<QuizRow | null> {
  return queryOne<QuizRow>(`SELECT id, user_id, course_id, lesson_id, pass_pct, attempts_limit, randomize FROM quizzes WHERE user_id = $1 AND lesson_id = $2`, [dataId, lessonId]);
}

async function questionRows(dataId: string, quizId: string): Promise<QuestionRow[]> {
  return query<QuestionRow>(`SELECT id, kind, prompt, options, correct, points, explanation, sort FROM quiz_questions WHERE user_id = $1 AND quiz_id = $2 ORDER BY sort ASC, id ASC`, [dataId, quizId]);
}

export async function gradableQuestions(dataId: string, quizId: string): Promise<GradableQuestion[]> {
  return (await questionRows(dataId, quizId)).map((q) => ({ id: q.id, kind: pick(QUESTION_KINDS, q.kind, "single"), points: Number(q.points) || 0, options: parseOptions(q.options), correct: parseJsonArray(q.correct) }));
}

/** Every quiz of a course with its questions and answers (builder). */
export async function quizzesForCourse(dataId: string, courseId: string): Promise<QuizStaffDTO[]> {
  const quizzes = await query<QuizRow>(`SELECT id, user_id, course_id, lesson_id, pass_pct, attempts_limit, randomize FROM quizzes WHERE user_id = $1 AND course_id = $2`, [dataId, courseId]);
  if (quizzes.length === 0) return [];
  const qs = await query<QuestionRow & { quiz_id: string }>(
    `SELECT id, quiz_id, kind, prompt, options, correct, points, explanation, sort FROM quiz_questions WHERE user_id = $1 AND quiz_id = ANY($2::text[]) ORDER BY sort ASC, id ASC`,
    [dataId, quizzes.map((q) => q.id)]
  );
  return quizzes.map((z) => ({
    id: z.id,
    lesson_id: z.lesson_id,
    pass_pct: Number(z.pass_pct),
    attempts_limit: z.attempts_limit === null ? null : Number(z.attempts_limit),
    randomize: Boolean(z.randomize),
    questions: qs
      .filter((q) => q.quiz_id === z.id)
      .map((q) => ({ id: q.id, kind: pick(QUESTION_KINDS, q.kind, "single"), prompt: q.prompt, options: parseOptions(q.options), correct: parseJsonArray(q.correct), points: Number(q.points) || 0, explanation: q.explanation })),
  }));
}

export interface LearnerQuestion {
  id: string;
  kind: QuestionKind;
  prompt: string;
  options: QuizOption[];
  points: number;
}

/** Questions without answers; randomised quizzes shuffle questions and options with a per-attempt seed. */
export async function learnerQuestions(dataId: string, quiz: QuizRow, seed: string): Promise<LearnerQuestion[]> {
  const rows = await questionRows(dataId, quiz.id);
  let list: LearnerQuestion[] = rows.map((q) => {
    const kind = pick(QUESTION_KINDS, q.kind, "single");
    const options = kind === "true_false" ? [{ id: "true", text: "True" }, { id: "false", text: "False" }] : kind === "short" ? [] : parseOptions(q.options);
    return { id: q.id, kind, prompt: q.prompt, options, points: Number(q.points) || 0 };
  });
  if (quiz.randomize) list = seededShuffle(list, seed).map((q) => (q.kind === "single" || q.kind === "multi" ? { ...q, options: seededShuffle(q.options, `${seed}:${q.id}`) } : q));
  return list;
}

/** Explanations + correct flags to show after an attempt (only for questions the learner got wrong, answers withheld while attempts remain). */
export async function questionExplanations(dataId: string, quizId: string): Promise<Map<string, string | null>> {
  return new Map((await questionRows(dataId, quizId)).map((q) => [q.id, q.explanation]));
}

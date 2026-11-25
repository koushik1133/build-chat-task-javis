import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { LearningError, notFound } from "./errors";
import { mustGetCourse, orderedLessons, courseSections, type CourseDTO, type LessonDTO } from "./courses";
import { enrollmentAccess, getEnrollmentRow, type EnrollmentRow } from "./enrollments";
import { getCertificateForEnrollment, issueCertificate, verifyUrl } from "./certificates";
import { getQuizForLesson, gradableQuestions, learnerQuestions, questionExplanations, type LearnerQuestion } from "./quizzes";
import { notifyCompleted, notifyGraded } from "./notify";
import { attemptsRemaining, computeProgress, dripAnchor, dripSchedule, gradeQuiz, parseVideoUrl, type QuizAnswers, type VideoEmbed } from "./pure";

/**
 * The learner side: outline with lock state, lesson content, start / complete,
 * quiz attempts, assignment submissions and the progress → completion →
 * certificate chain. A learner is identified by an enrolment the caller has
 * already proven they own (portal token → contact, or app session → staff profile).
 */

export type Learner = { dataId: string; contactId: string; staffId?: undefined } | { dataId: string; staffId: string; contactId?: undefined };

/** Load an enrolment and assert it belongs to this learner. */
export async function learnerEnrollment(learner: Learner, enrollmentId: string): Promise<EnrollmentRow> {
  const e = await getEnrollmentRow(learner.dataId, enrollmentId);
  const mine = e && (learner.contactId ? e.contact_id === learner.contactId : e.staff_id === learner.staffId);
  if (!e || !mine) throw notFound("Enrolment");
  return e;
}

async function cohortStart(dataId: string, cohortId: string | null): Promise<string | null> {
  if (!cohortId) return null;
  const c = await queryOne<{ start_date: string }>(`SELECT start_date::text AS start_date FROM course_cohorts WHERE user_id = $1 AND id = $2`, [dataId, cohortId]);
  return c?.start_date ?? null;
}

async function completedSet(dataId: string, enrollmentId: string): Promise<Set<string>> {
  const rows = await query<{ lesson_id: string }>(`SELECT lesson_id FROM lesson_progress WHERE user_id = $1 AND enrollment_id = $2 AND status = 'completed'`, [dataId, enrollmentId]);
  return new Set(rows.map((r) => r.lesson_id));
}

export interface OutlineLesson {
  id: string;
  title: string;
  kind: LessonDTO["kind"];
  duration_min: number;
  unlocked: boolean;
  unlock_at: string;
  completed: boolean;
}

export interface LearnerOutline {
  enrollment: { id: string; status: string; progress_pct: number; enrolled_at: string; completed_at: string | null };
  course: { id: string; title: string; summary: string | null; description_md: string | null; certificate_enabled: boolean };
  access: { ok: boolean; reason: string | null };
  sections: Array<{ id: string; title: string; lessons: OutlineLesson[] }>;
  progress: ReturnType<typeof computeProgress>;
  certificate: { number: string; verification_code: string; verify_url: string; issued_at: string; revoked: boolean } | null;
}

export async function learnerOutline(learner: Learner, enrollmentId: string, now: Date = new Date()): Promise<LearnerOutline> {
  const e = await learnerEnrollment(learner, enrollmentId);
  const course = await mustGetCourse(learner.dataId, e.course_id);
  const [sections, done, start, access, cert] = await Promise.all([
    courseSections(learner.dataId, course.id),
    completedSet(learner.dataId, e.id),
    cohortStart(learner.dataId, e.cohort_id),
    enrollmentAccess(learner.dataId, e, course),
    getCertificateForEnrollment(learner.dataId, e.id),
  ]);
  const all = sections.flatMap((s) => s.lessons);
  const sched = new Map(dripSchedule(all, dripAnchor(e.enrolled_at, start), now).map((s) => [s.id, s]));
  return {
    enrollment: { id: e.id, status: e.status, progress_pct: Number(e.progress_pct) || 0, enrolled_at: new Date(e.enrolled_at).toISOString(), completed_at: e.completed_at ? new Date(e.completed_at).toISOString() : null },
    course: { id: course.id, title: course.title, summary: course.summary, description_md: course.description_md, certificate_enabled: course.certificate_enabled },
    access,
    sections: sections.map((s) => ({
      id: s.id,
      title: s.title,
      lessons: s.lessons.map((l) => ({ id: l.id, title: l.title, kind: l.kind, duration_min: l.duration_min, unlocked: access.ok && Boolean(sched.get(l.id)?.unlocked), unlock_at: sched.get(l.id)?.unlock_at ?? new Date(e.enrolled_at).toISOString(), completed: done.has(l.id) })),
    })),
    progress: computeProgress(all.map((l) => l.id), done),
    certificate: cert ? { number: cert.number, verification_code: cert.verification_code, verify_url: verifyUrl(cert.verification_code), issued_at: new Date(cert.issued_at).toISOString(), revoked: Boolean(cert.revoked_at) } : null,
  };
}

interface LessonContext {
  e: EnrollmentRow;
  course: CourseDTO;
  lesson: LessonDTO;
}

/** Resolve a lesson for a learner and enforce access + drip lock. */
async function openLesson(learner: Learner, enrollmentId: string, lessonId: string, now: Date): Promise<LessonContext> {
  const e = await learnerEnrollment(learner, enrollmentId);
  const course = await mustGetCourse(learner.dataId, e.course_id);
  const access = await enrollmentAccess(learner.dataId, e, course);
  if (!access.ok) throw new LearningError(403, access.reason ?? "no_access", access.reason === "membership_inactive" ? "Your membership is not active, so new lessons are locked." : "You no longer have access to this course.");
  const lessons = await orderedLessons(learner.dataId, course.id);
  const lesson = lessons.find((l) => l.id === lessonId);
  if (!lesson) throw notFound("Lesson");
  const start = await cohortStart(learner.dataId, e.cohort_id);
  const [sched] = dripSchedule([lesson], dripAnchor(e.enrolled_at, start), now);
  if (!sched.unlocked) throw new LearningError(403, "lesson_locked", "This lesson is not available yet.", { unlock_at: sched.unlock_at });
  return { e, course, lesson };
}

export interface LearnerLesson {
  id: string;
  title: string;
  kind: LessonDTO["kind"];
  body_md: string | null;
  duration_min: number;
  video: VideoEmbed | null;
  file: { attachment_id: string; file_name: string } | null;
  completed: boolean;
  quiz: {
    pass_pct: number;
    attempts_used: number;
    attempts_remaining: number | null;
    passed: boolean;
    questions: LearnerQuestion[];
    last_attempt: { score_pct: number; passed: boolean; created_at: string; results: Array<{ question_id: string; correct: boolean; explanation: string | null }> } | null;
  } | null;
  submission: { id: string; status: string; body_md: string | null; has_file: boolean; grade_pct: number | null; feedback: string | null; submitted_at: string } | null;
}

export async function learnerLesson(learner: Learner, enrollmentId: string, lessonId: string, now: Date = new Date()): Promise<LearnerLesson> {
  const { e, lesson } = await openLesson(learner, enrollmentId, lessonId, now);
  const dataId = learner.dataId;
  const done = await queryOne<{ status: string }>(`SELECT status FROM lesson_progress WHERE user_id = $1 AND enrollment_id = $2 AND lesson_id = $3`, [dataId, e.id, lesson.id]);
  const out: LearnerLesson = {
    id: lesson.id,
    title: lesson.title,
    kind: lesson.kind,
    body_md: lesson.body_md,
    duration_min: lesson.duration_min,
    video: lesson.kind === "video_url" ? parseVideoUrl(lesson.video_url) : null,
    file: null,
    completed: done?.status === "completed",
    quiz: null,
    submission: null,
  };
  if (lesson.kind === "file" && lesson.attachment_id) {
    const a = await queryOne<{ file_name: string }>(`SELECT file_name FROM attachments WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`, [dataId, lesson.attachment_id]).catch(() => null);
    if (a) out.file = { attachment_id: lesson.attachment_id, file_name: a.file_name };
  }
  if (lesson.kind === "quiz") {
    const quiz = await getQuizForLesson(dataId, lesson.id);
    if (quiz) {
      const attempts = await query<{ attempt_no: number; score_pct: number; passed: boolean; results: string | null; created_at: string | Date }>(
        `SELECT attempt_no, score_pct, passed, results, created_at FROM quiz_attempts WHERE user_id = $1 AND enrollment_id = $2 AND quiz_id = $3 ORDER BY attempt_no DESC`,
        [dataId, e.id, quiz.id]
      );
      const last = attempts[0];
      const explain = last ? await questionExplanations(dataId, quiz.id) : new Map<string, string | null>();
      let results: Array<{ question_id: string; correct: boolean; explanation: string | null }> = [];
      if (last?.results) {
        try {
          const parsed = JSON.parse(last.results) as Array<{ question_id: string; correct: boolean }>;
          results = parsed.map((r) => ({ question_id: r.question_id, correct: Boolean(r.correct), explanation: explain.get(r.question_id) ?? null }));
        } catch {
          results = [];
        }
      }
      out.quiz = {
        pass_pct: Number(quiz.pass_pct),
        attempts_used: attempts.length,
        attempts_remaining: attemptsRemaining(attempts.length, quiz.attempts_limit),
        passed: attempts.some((a) => a.passed),
        questions: await learnerQuestions(dataId, quiz, `${e.id}:${attempts.length + 1}`),
        last_attempt: last ? { score_pct: Number(last.score_pct), passed: Boolean(last.passed), created_at: new Date(last.created_at).toISOString(), results } : null,
      };
    }
  }
  if (lesson.kind === "assignment") {
    const s = await queryOne<{ id: string; status: string; body_md: string | null; attachment_id: string | null; grade_pct: number | null; feedback: string | null; submitted_at: string | Date }>(
      `SELECT id, status, body_md, attachment_id, grade_pct, feedback, submitted_at FROM assignment_submissions WHERE user_id = $1 AND enrollment_id = $2 AND lesson_id = $3 ORDER BY submitted_at DESC LIMIT 1`,
      [dataId, e.id, lesson.id]
    );
    if (s) out.submission = { id: s.id, status: s.status, body_md: s.body_md, has_file: Boolean(s.attachment_id), grade_pct: s.grade_pct === null ? null : Number(s.grade_pct), feedback: s.feedback, submitted_at: new Date(s.submitted_at).toISOString() };
  }
  await touchStarted(dataId, e, lesson.id);
  return out;
}

/** The lesson's file attachment id, after the same access + drip checks as viewing it. */
export async function learnerLessonFile(learner: Learner, enrollmentId: string, lessonId: string, now: Date = new Date()): Promise<string> {
  const { lesson } = await openLesson(learner, enrollmentId, lessonId, now);
  if (lesson.kind !== "file" || !lesson.attachment_id) throw notFound("File");
  return lesson.attachment_id;
}

async function touchStarted(dataId: string, e: EnrollmentRow, lessonId: string): Promise<void> {
  await query(
    `INSERT INTO lesson_progress (user_id, enrollment_id, lesson_id, course_id, status) VALUES ($1, $2, $3, $4, 'started') ON CONFLICT (user_id, enrollment_id, lesson_id) DO NOTHING`,
    [dataId, e.id, lessonId, e.course_id]
  );
  await query(`UPDATE course_enrollments SET started_at = COALESCE(started_at, NOW()), last_activity_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, e.id]);
}

/** Mark a lesson complete (idempotent) and recompute progress. Emits lesson.completed once per lesson. */
async function markComplete(dataId: string, e: EnrollmentRow, lesson: Pick<LessonDTO, "id" | "title">): Promise<void> {
  await touchStarted(dataId, e, lesson.id);
  const flipped = await query<{ lesson_id: string }>(
    `UPDATE lesson_progress SET status = 'completed', completed_at = NOW() WHERE user_id = $1 AND enrollment_id = $2 AND lesson_id = $3 AND status <> 'completed' RETURNING lesson_id`,
    [dataId, e.id, lesson.id]
  );
  if (flipped.length > 0) {
    await emitEvent(dataId, { type: "lesson.completed", entity: "course_enrollment", entityId: e.id, data: { course_id: e.course_id, lesson_id: lesson.id, lesson_title: lesson.title, contact_id: e.contact_id, staff_id: e.staff_id } });
  }
  await recomputeProgress(dataId, e.id);
}

/**
 * Recompute progress_pct; when every lesson is complete, flip active → completed
 * exactly once (conditional UPDATE), emit course.completed and issue the certificate.
 */
export async function recomputeProgress(dataId: string, enrollmentId: string): Promise<{ pct: number; completedNow: boolean }> {
  const e = await getEnrollmentRow(dataId, enrollmentId);
  if (!e) throw notFound("Enrolment");
  const [lessons, done] = await Promise.all([orderedLessons(dataId, e.course_id), completedSet(dataId, e.id)]);
  const p = computeProgress(lessons.map((l) => l.id), done);
  await query(`UPDATE course_enrollments SET progress_pct = $3, last_activity_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, e.id, p.pct]);
  if (!p.done) return { pct: p.pct, completedNow: false };
  const flipped = await query<{ id: string }>(`UPDATE course_enrollments SET status = 'completed', completed_at = NOW(), progress_pct = 100 WHERE user_id = $1 AND id = $2 AND status = 'active' RETURNING id`, [dataId, e.id]);
  if (flipped.length === 0) return { pct: p.pct, completedNow: false };
  const course = await mustGetCourse(dataId, e.course_id);
  await emitEvent(dataId, { type: "course.completed", entity: "course_enrollment", entityId: e.id, data: { course_id: course.id, course_title: course.title, contact_id: e.contact_id, staff_id: e.staff_id } });
  let url: string | null = null;
  if (course.certificate_enabled) {
    const { certificate } = await issueCertificate(dataId, e, course);
    url = verifyUrl(certificate.verification_code);
  }
  await notifyCompleted(dataId, course, e, url);
  return { pct: 100, completedNow: true };
}

/* ─── Actions ─────────────────────────────────────────────────────────── */

export const LearnerActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("complete"), lesson_id: z.string().min(1).max(100) }).strict(),
  z
    .object({
      action: z.literal("submit_quiz"),
      lesson_id: z.string().min(1).max(100),
      answers: z.record(z.string().max(100), z.union([z.array(z.string().max(500)).max(20), z.string().max(2000), z.boolean(), z.null()])),
    })
    .strict(),
]);
export type LearnerAction = z.infer<typeof LearnerActionSchema>;

export interface QuizSubmitResult {
  attempt_no: number;
  score_pct: number;
  passed: boolean;
  attempts_remaining: number | null;
}

export async function runLearnerAction(learner: Learner, enrollmentId: string, action: LearnerAction, now: Date = new Date()): Promise<{ ok: true; quiz?: QuizSubmitResult }> {
  const { e, lesson } = await openLesson(learner, enrollmentId, action.lesson_id, now);
  if (action.action === "complete") {
    if (lesson.kind === "quiz") throw new LearningError(409, "quiz_required", "Pass the quiz to complete this lesson");
    if (lesson.kind === "assignment") throw new LearningError(409, "assignment_required", "This lesson completes when your assignment is approved");
    await markComplete(learner.dataId, e, lesson);
    return { ok: true };
  }
  return { ok: true, quiz: await submitQuiz(learner.dataId, e, lesson, action.answers) };
}

async function submitQuiz(dataId: string, e: EnrollmentRow, lesson: LessonDTO, answers: QuizAnswers): Promise<QuizSubmitResult> {
  if (lesson.kind !== "quiz") throw new LearningError(400, "not_a_quiz", "This lesson is not a quiz");
  const quiz = await getQuizForLesson(dataId, lesson.id);
  if (!quiz) throw notFound("Quiz");
  const questions = await gradableQuestions(dataId, quiz.id);
  if (questions.length === 0) throw new LearningError(409, "empty_quiz", "This quiz has no questions yet");
  const grade = gradeQuiz(questions, answers, Number(quiz.pass_pct));
  // Attempt numbers are unique per (enrolment, quiz): two concurrent submits cannot both take the last attempt.
  for (let i = 0; i < 3; i++) {
    const used = await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM quiz_attempts WHERE user_id = $1 AND enrollment_id = $2 AND quiz_id = $3`, [dataId, e.id, quiz.id]);
    const n = Number(used?.n ?? 0);
    const left = attemptsRemaining(n, quiz.attempts_limit);
    if (left !== null && left <= 0) throw new LearningError(409, "no_attempts_left", "You have used every attempt for this quiz");
    const ins = await query<{ id: string }>(
      `INSERT INTO quiz_attempts (id, user_id, enrollment_id, quiz_id, lesson_id, course_id, attempt_no, answers, results, score_points, max_points, score_pct, passed, graded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
       ON CONFLICT (user_id, enrollment_id, quiz_id, attempt_no) DO NOTHING RETURNING id`,
      [randomUUID(), dataId, e.id, quiz.id, lesson.id, e.course_id, n + 1, JSON.stringify(answers), JSON.stringify(grade.results.map((r) => ({ question_id: r.question_id, correct: r.correct, earned: r.earned, points: r.points }))), grade.score_points, grade.max_points, grade.score_pct, grade.passed]
    );
    if (ins.length === 0) continue;
    if (grade.passed) await markComplete(dataId, e, lesson);
    else await touchStarted(dataId, e, lesson.id);
    return { attempt_no: n + 1, score_pct: grade.score_pct, passed: grade.passed, attempts_remaining: attemptsRemaining(n + 1, quiz.attempts_limit) };
  }
  throw new LearningError(409, "attempt_conflict", "Another attempt was submitted at the same time; reload and try again");
}

/* ─── Assignments ─────────────────────────────────────────────────────── */

export const SubmissionTextSchema = z.string().max(20_000);

/** Record a submission (text and/or an already-stored attachment id). Re-submitting after "needs revision" adds a new row. */
export async function submitAssignment(learner: Learner, enrollmentId: string, lessonId: string, input: { id?: string; body_md: string | null; attachmentId: string | null }, now: Date = new Date()): Promise<{ id: string }> {
  const { e, lesson } = await openLesson(learner, enrollmentId, lessonId, now);
  if (lesson.kind !== "assignment") throw new LearningError(400, "not_an_assignment", "This lesson is not an assignment");
  if (!input.body_md?.trim() && !input.attachmentId) throw new LearningError(400, "empty_submission", "Add some text or attach a file");
  await assertNoOpenSubmission(learner.dataId, e.id, lesson.id);
  const id = input.id ?? randomUUID();
  await query(
    `INSERT INTO assignment_submissions (id, user_id, enrollment_id, lesson_id, course_id, body_md, attachment_id, status) VALUES ($1, $2, $3, $4, $5, $6, $7, 'submitted')`,
    [id, learner.dataId, e.id, lesson.id, e.course_id, input.body_md?.trim() || null, input.attachmentId]
  );
  await touchStarted(learner.dataId, e, lesson.id);
  return { id };
}

/** Assignment lessons accept submissions: check before storing an uploaded file. */
export async function assertCanSubmit(learner: Learner, enrollmentId: string, lessonId: string, now: Date = new Date()): Promise<void> {
  const { e, lesson } = await openLesson(learner, enrollmentId, lessonId, now);
  if (lesson.kind !== "assignment") throw new LearningError(400, "not_an_assignment", "This lesson is not an assignment");
  await assertNoOpenSubmission(learner.dataId, e.id, lesson.id);
}

/** One submission at a time: refuse while one is approved or still waiting for review. */
async function assertNoOpenSubmission(dataId: string, enrollmentId: string, lessonId: string): Promise<void> {
  const open = await queryOne<{ status: string }>(
    `SELECT status FROM assignment_submissions WHERE user_id = $1 AND enrollment_id = $2 AND lesson_id = $3 AND status IN ('passed', 'submitted') ORDER BY submitted_at DESC LIMIT 1`,
    [dataId, enrollmentId, lessonId]
  );
  if (open?.status === "passed") throw new LearningError(409, "already_passed", "This assignment is already approved");
  if (open?.status === "submitted") throw new LearningError(409, "awaiting_review", "Your last submission is still waiting for review");
}

export const GradeSchema = z
  .object({
    status: z.enum(["passed", "needs_revision"]),
    grade_pct: z.number().int().min(0).max(100).nullable().optional(),
    feedback: z.string().trim().max(5000).nullable().optional(),
  })
  .strict();

export interface GradeActor {
  userId: string;
  email: string | null;
}

/** True when the person grading is the learner: their own staff profile, or a customer record with their address. */
export async function isOwnEnrollment(dataId: string, e: Pick<EnrollmentRow, "contact_id" | "staff_id">, actor: GradeActor): Promise<boolean> {
  const email = actor.email?.trim().toLowerCase() || null;
  if (e.staff_id) {
    const mine = await queryOne<{ id: string }>(
      `SELECT sp.id FROM staff_profiles sp LEFT JOIN memberships m ON m.id = sp.membership_id
        WHERE sp.user_id = $1 AND sp.id = $2 AND (m.user_id = $3 OR ($4::text IS NOT NULL AND LOWER(sp.email) = $4))`,
      [dataId, e.staff_id, actor.userId, email]
    );
    if (mine) return true;
  }
  if (e.contact_id && email) {
    return Boolean(await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2 AND LOWER(email) = $3`, [dataId, e.contact_id, email]));
  }
  return false;
}

/** Staff grading: passed marks the lesson complete (and may complete the course). Nobody grades their own work. */
export async function gradeSubmission(dataId: string, submissionId: string, input: z.infer<typeof GradeSchema>, actor: GradeActor): Promise<{ id: string; status: string; course_completed: boolean }> {
  const s = await queryOne<{ id: string; enrollment_id: string; lesson_id: string; status: string }>(`SELECT id, enrollment_id, lesson_id, status FROM assignment_submissions WHERE user_id = $1 AND id = $2`, [dataId, submissionId]);
  if (!s) throw notFound("Submission");
  const e = await getEnrollmentRow(dataId, s.enrollment_id);
  if (!e) throw notFound("Enrolment");
  if (await isOwnEnrollment(dataId, e, actor)) throw new LearningError(403, "own_submission", "You cannot grade your own work. Ask someone else on your team.");
  const updated = await query<{ id: string }>(
    `UPDATE assignment_submissions SET status = $3, grade_pct = $4, feedback = $5, graded_by = $6, graded_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'submitted' RETURNING id`,
    [dataId, s.id, input.status, input.grade_pct ?? null, input.feedback ?? null, actor.userId]
  );
  if (updated.length === 0) throw new LearningError(409, "already_graded", "This submission has already been graded");
  const lesson = (await orderedLessons(dataId, e.course_id)).find((l) => l.id === s.lesson_id);
  let completedNow = false;
  if (input.status === "passed" && lesson) {
    const before = e.status;
    await markComplete(dataId, e, lesson);
    const after = await getEnrollmentRow(dataId, e.id);
    completedNow = before === "active" && after?.status === "completed";
  }
  const course = await mustGetCourse(dataId, e.course_id);
  await notifyGraded(dataId, course, e, lesson?.title ?? "Assignment", input.status === "passed", input.feedback ?? null);
  return { id: s.id, status: input.status, course_completed: completedNow };
}

export interface GradingItem {
  id: string;
  enrollment_id: string;
  course_id: string;
  course_title: string | null;
  lesson_id: string;
  lesson_title: string | null;
  learner_name: string | null;
  body_md: string | null;
  attachment_id: string | null;
  status: string;
  submitted_at: string;
}

export async function gradingQueue(dataId: string, opts: { status?: "submitted" | "passed" | "needs_revision"; courseId?: string | null; limit?: number } = {}): Promise<GradingItem[]> {
  const params: unknown[] = [dataId, opts.status ?? "submitted"];
  let where = "s.user_id = $1 AND s.status = $2";
  if (opts.courseId) {
    params.push(opts.courseId);
    where += ` AND s.course_id = $${params.length}`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 300));
  const rows = await query<GradingItem & { submitted_at: string | Date }>(
    `SELECT s.id, s.enrollment_id, s.course_id, co.title AS course_title, s.lesson_id, l.title AS lesson_title, COALESCE(ct.full_name, sp.display_name) AS learner_name, s.body_md, s.attachment_id, s.status, s.submitted_at
       FROM assignment_submissions s
       LEFT JOIN courses co ON co.id = s.course_id AND co.user_id = s.user_id
       LEFT JOIN lessons l ON l.id = s.lesson_id AND l.user_id = s.user_id
       LEFT JOIN course_enrollments e ON e.id = s.enrollment_id AND e.user_id = s.user_id
       LEFT JOIN crm_contacts ct ON ct.id = e.contact_id AND ct.user_id = s.user_id
       LEFT JOIN staff_profiles sp ON sp.id = e.staff_id AND sp.user_id = s.user_id
      WHERE ${where} ORDER BY s.submitted_at ASC LIMIT $${params.length}`,
    params
  );
  return rows.map((r) => ({ ...r, submitted_at: new Date(r.submitted_at).toISOString() }));
}

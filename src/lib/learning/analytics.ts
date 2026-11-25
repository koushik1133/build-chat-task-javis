import { query } from "@/lib/dsql";
import { mustGetCourse, orderedLessons } from "./courses";
import { completionFunnel, dropOff, type Funnel } from "./pure";

/** Course analytics: completion funnel, quiz pass rates and the lesson where unfinished learners stall. */

export interface QuizStat {
  lesson_id: string;
  lesson_title: string;
  attempts: number;
  learners: number;
  passed_learners: number;
  pass_rate_pct: number | null;
  avg_score_pct: number | null;
}

export interface CourseAnalytics {
  course_id: string;
  funnel: Funnel;
  completion_rate_pct: number | null;
  quizzes: QuizStat[];
  drop_off: Array<{ lesson_id: string; lesson_title: string; learners: number }>;
  lessons: Array<{ lesson_id: string; title: string; completed: number }>;
}

const MAX_ENROLLMENTS = 5000;

export async function courseAnalytics(dataId: string, courseId: string): Promise<CourseAnalytics> {
  await mustGetCourse(dataId, courseId);
  const [lessons, enrollments, progress, attempts] = await Promise.all([
    orderedLessons(dataId, courseId),
    query<{ id: string; status: string; progress_pct: number; started_at: string | null }>(
      `SELECT id, status, progress_pct, started_at FROM course_enrollments WHERE user_id = $1 AND course_id = $2 AND status <> 'revoked' ORDER BY created_at DESC LIMIT ${MAX_ENROLLMENTS}`,
      [dataId, courseId]
    ),
    query<{ enrollment_id: string; lesson_id: string }>(`SELECT enrollment_id, lesson_id FROM lesson_progress WHERE user_id = $1 AND course_id = $2 AND status = 'completed'`, [dataId, courseId]),
    query<{ lesson_id: string; attempts: string; learners: string; passed_learners: string; avg_pct: string | null }>(
      `SELECT lesson_id, COUNT(*)::text AS attempts, COUNT(DISTINCT enrollment_id)::text AS learners,
              COUNT(DISTINCT CASE WHEN passed THEN enrollment_id END)::text AS passed_learners, AVG(score_pct)::text AS avg_pct
         FROM quiz_attempts WHERE user_id = $1 AND course_id = $2 GROUP BY lesson_id`,
      [dataId, courseId]
    ),
  ]);
  const funnel = completionFunnel(enrollments.map((e) => ({ started: Boolean(e.started_at), progress_pct: Number(e.progress_pct) || 0, completed: e.status === "completed" })));
  const byEnrollment = new Map<string, Set<string>>();
  for (const p of progress) {
    let s = byEnrollment.get(p.enrollment_id);
    if (!s) byEnrollment.set(p.enrollment_id, (s = new Set()));
    s.add(p.lesson_id);
  }
  const ids = lessons.map((l) => l.id);
  const title = new Map(lessons.map((l) => [l.id, l.title]));
  const unfinished = enrollments.filter((e) => e.status === "active").map((e) => byEnrollment.get(e.id) ?? new Set<string>());
  const perLesson = new Map<string, number>();
  for (const p of progress) perLesson.set(p.lesson_id, (perLesson.get(p.lesson_id) ?? 0) + 1);
  return {
    course_id: courseId,
    funnel,
    completion_rate_pct: funnel.enrolled === 0 ? null : Math.round((funnel.completed / funnel.enrolled) * 100),
    quizzes: lessons
      .filter((l) => l.kind === "quiz")
      .map((l) => {
        const a = attempts.find((x) => x.lesson_id === l.id);
        const learners = Number(a?.learners ?? 0);
        const passed = Number(a?.passed_learners ?? 0);
        return {
          lesson_id: l.id,
          lesson_title: l.title,
          attempts: Number(a?.attempts ?? 0),
          learners,
          passed_learners: passed,
          pass_rate_pct: learners === 0 ? null : Math.round((passed / learners) * 100),
          avg_score_pct: a?.avg_pct ? Math.round(Number(a.avg_pct)) : null,
        };
      }),
    drop_off: dropOff(ids, unfinished)
      .slice(0, 5)
      .map((d) => ({ ...d, lesson_title: title.get(d.lesson_id) ?? "" })),
    lessons: lessons.map((l) => ({ lesson_id: l.id, title: l.title, completed: perLesson.get(l.id) ?? 0 })),
  };
}

export interface LearningOverview {
  courses: number;
  published: number;
  active_learners: number;
  completions_30d: number;
  certificates: number;
  pending_grading: number;
}

export async function learningOverview(dataId: string): Promise<LearningOverview> {
  const [c, e, cert, g] = await Promise.all([
    query<{ status: string; n: string }>(`SELECT status, COUNT(*)::text AS n FROM courses WHERE user_id = $1 GROUP BY status`, [dataId]),
    query<{ active: string; recent: string }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'active')::text AS active, COUNT(*) FILTER (WHERE status = 'completed' AND completed_at > NOW() - INTERVAL '30 days')::text AS recent FROM course_enrollments WHERE user_id = $1`,
      [dataId]
    ),
    query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM course_certificates WHERE user_id = $1 AND revoked_at IS NULL`, [dataId]),
    query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM assignment_submissions WHERE user_id = $1 AND status = 'submitted'`, [dataId]),
  ]);
  return {
    courses: c.filter((r) => r.status !== "archived").reduce((s, r) => s + Number(r.n), 0),
    published: Number(c.find((r) => r.status === "published")?.n ?? 0),
    active_learners: Number(e[0]?.active ?? 0),
    completions_30d: Number(e[0]?.recent ?? 0),
    certificates: Number(cert[0]?.n ?? 0),
    pending_grading: Number(g[0]?.n ?? 0),
  };
}

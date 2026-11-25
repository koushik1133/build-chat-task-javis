/**
 * Learning platform: pure, client-safe helpers (no DB). Drip unlocking,
 * progress computation, quiz grading, video URL allowlist and seeded
 * question ordering all live here so they are unit-tested in isolation.
 */

export const COURSE_STATUSES = ["draft", "published", "archived"] as const;
export type CourseStatus = (typeof COURSE_STATUSES)[number];
export const COURSE_VISIBILITIES = ["public", "members", "internal"] as const;
export type CourseVisibility = (typeof COURSE_VISIBILITIES)[number];
export const LESSON_KINDS = ["text", "video_url", "file", "quiz", "assignment"] as const;
export type LessonKind = (typeof LESSON_KINDS)[number];
export const QUESTION_KINDS = ["single", "multi", "true_false", "short"] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const ENROLLMENT_SOURCES = ["purchase", "membership", "manual", "invite", "self"] as const;
export type EnrollmentSource = (typeof ENROLLMENT_SOURCES)[number];
export const ENROLLMENT_STATUSES = ["active", "completed", "revoked"] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];
export const SUBMISSION_STATUSES = ["submitted", "passed", "needs_revision"] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export const LESSON_KIND_LABEL: Record<LessonKind, string> = { text: "Text", video_url: "Video", file: "File", quiz: "Quiz", assignment: "Assignment" };
export const VISIBILITY_LABEL: Record<CourseVisibility, string> = { public: "Public", members: "Members only", internal: "Internal (staff)" };

const DAY_MS = 86_400_000;

export function pick<T extends string>(list: readonly T[], v: unknown, fallback: T): T {
  return typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback;
}

export function slugifyCourse(s: string): string {
  return (
    s
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "course"
  );
}

export function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/* ─── Video allowlist ─────────────────────────────────────────────────── */

export type VideoProvider = "youtube" | "vimeo" | "loom" | "mp4";
export interface VideoEmbed {
  provider: VideoProvider;
  /** iframe src for hosted players; the file URL for mp4. */
  src: string;
}

/**
 * Validate a lesson video URL against the allowlist and return how to embed it.
 * Only https; YouTube (watch / youtu.be / embed / shorts), Vimeo, Loom share links
 * and direct .mp4 files. Anything else returns null.
 */
export function parseVideoUrl(raw: string | null | undefined): VideoEmbed | null {
  if (!raw || raw.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  const id = /^[A-Za-z0-9_-]{6,64}$/;
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    let v: string | null = null;
    if (u.pathname === "/watch") v = u.searchParams.get("v");
    else {
      const m = /^\/(?:embed|shorts|live)\/([^/]+)/.exec(u.pathname);
      if (m) v = m[1];
    }
    return v && id.test(v) ? { provider: "youtube", src: `https://www.youtube-nocookie.com/embed/${v}` } : null;
  }
  if (host === "youtu.be") {
    const v = u.pathname.slice(1).split("/")[0];
    return id.test(v) ? { provider: "youtube", src: `https://www.youtube-nocookie.com/embed/${v}` } : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = /^\/(?:video\/)?(\d{4,12})(?:\/([0-9a-f]{6,20}))?\/?$/.exec(u.pathname);
    if (!m) return null;
    return { provider: "vimeo", src: `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ""}` };
  }
  if (host === "loom.com") {
    const m = /^\/(?:share|embed)\/([0-9a-f]{16,64})\/?$/.exec(u.pathname);
    return m ? { provider: "loom", src: `https://www.loom.com/embed/${m[1]}` } : null;
  }
  if (/\.mp4$/i.test(u.pathname)) return { provider: "mp4", src: u.toString() };
  return null;
}

/* ─── Drip unlocking ──────────────────────────────────────────────────── */

export interface DripLesson {
  id: string;
  drip_days: number;
  is_preview?: boolean;
}

/** When the drip clock starts: the cohort start (midnight UTC) when the learner is in a cohort, else the enrolment time. */
export function dripAnchor(enrolledAt: Date | string, cohortStart?: string | Date | null): Date {
  if (cohortStart) {
    const d = typeof cohortStart === "string" ? new Date(`${cohortStart.slice(0, 10)}T00:00:00Z`) : cohortStart;
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date(enrolledAt);
}

/** The instant a lesson unlocks for a learner. */
export function lessonUnlockAt(lesson: DripLesson, anchor: Date): Date {
  const days = Math.max(0, Math.floor(Number(lesson.drip_days) || 0));
  return new Date(anchor.getTime() + days * DAY_MS);
}

export interface LessonAvailability {
  id: string;
  unlocked: boolean;
  unlock_at: string;
}

/**
 * Availability of every lesson. Before a cohort starts nothing is unlocked (except
 * preview lessons, which are public anyway). After that, a lesson unlocks
 * `drip_days` after the anchor.
 */
export function dripSchedule(lessons: readonly DripLesson[], anchor: Date, now: Date = new Date()): LessonAvailability[] {
  return lessons.map((l) => {
    const at = lessonUnlockAt(l, anchor);
    return { id: l.id, unlocked: Boolean(l.is_preview) || at.getTime() <= now.getTime(), unlock_at: at.toISOString() };
  });
}

/** Lessons that unlocked inside (since, now] — what a drip notification announces. Previews and day-0 lessons are excluded. */
export function newlyUnlocked(lessons: readonly DripLesson[], anchor: Date, since: Date, now: Date = new Date()): string[] {
  return lessons
    .filter((l) => (Number(l.drip_days) || 0) > 0 && !l.is_preview)
    .filter((l) => {
      const t = lessonUnlockAt(l, anchor).getTime();
      return t > since.getTime() && t <= now.getTime();
    })
    .map((l) => l.id);
}

/* ─── Progress ────────────────────────────────────────────────────────── */

export interface ProgressSummary {
  total: number;
  completed: number;
  pct: number;
  done: boolean;
  /** First lesson (in course order) not yet completed; null when done. */
  next_lesson_id: string | null;
}

/** Progress over the course's lessons in order. Completed ids that are no longer in the course are ignored. */
export function computeProgress(orderedLessonIds: readonly string[], completedIds: Iterable<string>): ProgressSummary {
  const done = new Set(completedIds);
  const total = orderedLessonIds.length;
  const completed = orderedLessonIds.filter((id) => done.has(id)).length;
  const pct = total === 0 ? 0 : Math.floor((completed / total) * 100);
  const next = orderedLessonIds.find((id) => !done.has(id)) ?? null;
  return { total, completed, pct, done: total > 0 && completed === total, next_lesson_id: next };
}

/* ─── Quiz grading ───────────────────────────────────────────────────── */

export interface QuizOption {
  id: string;
  text: string;
}

export interface GradableQuestion {
  id: string;
  kind: QuestionKind;
  points: number;
  options: QuizOption[];
  /** single/multi: option ids; true_false: ["true"] or ["false"]; short: accepted answers. */
  correct: string[];
}

export type QuizAnswers = Record<string, string[] | string | boolean | null | undefined>;

export interface QuestionResult {
  question_id: string;
  correct: boolean;
  points: number;
  earned: number;
}

export interface QuizGrade {
  score_points: number;
  max_points: number;
  score_pct: number;
  passed: boolean;
  results: QuestionResult[];
}

/** Lowercase, trim, collapse whitespace, drop trailing punctuation — for short-answer comparison. */
export function normalizeShortAnswer(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!?,;:]+$/g, "");
}

function asList(v: QuizAnswers[string]): string[] {
  if (v === null || v === undefined) return [];
  if (typeof v === "boolean") return [v ? "true" : "false"];
  if (typeof v === "string") return [v];
  return v.filter((x): x is string => typeof x === "string");
}

/** All-or-nothing per question. multi requires the exact set of correct options. */
export function gradeQuestion(q: GradableQuestion, answer: QuizAnswers[string]): QuestionResult {
  const pts = Math.max(0, Math.floor(Number(q.points) || 0));
  const given = asList(answer);
  let ok = false;
  if (q.kind === "single") {
    ok = given.length === 1 && q.correct.length > 0 && q.correct.includes(given[0]);
  } else if (q.kind === "multi") {
    const want = new Set(q.correct);
    const got = new Set(given);
    ok = want.size > 0 && want.size === got.size && [...want].every((c) => got.has(c));
  } else if (q.kind === "true_false") {
    ok = given.length === 1 && q.correct.length > 0 && given[0].toLowerCase() === q.correct[0].toLowerCase();
  } else {
    const text = given[0];
    ok = typeof text === "string" && text.trim() !== "" && q.correct.some((c) => normalizeShortAnswer(c) === normalizeShortAnswer(text));
  }
  return { question_id: q.id, correct: ok, points: pts, earned: ok ? pts : 0 };
}

/** Grade a whole attempt. pass when score_pct >= passPct (an empty quiz never passes). */
export function gradeQuiz(questions: readonly GradableQuestion[], answers: QuizAnswers, passPct: number): QuizGrade {
  const results = questions.map((q) => gradeQuestion(q, answers[q.id]));
  const max = results.reduce((s, r) => s + r.points, 0);
  const score = results.reduce((s, r) => s + r.earned, 0);
  const pct = max === 0 ? 0 : Math.floor((score / max) * 100);
  const pass = Math.min(100, Math.max(0, Math.floor(Number(passPct) || 0)));
  return { score_points: score, max_points: max, score_pct: pct, passed: questions.length > 0 && max > 0 && pct >= pass, results };
}

/** Attempts left; null = unlimited. */
export function attemptsRemaining(used: number, limit: number | null | undefined): number | null {
  if (limit === null || limit === undefined || limit <= 0) return null;
  return Math.max(0, limit - used);
}

/** Validate an authored question; returns an error message or null. */
export function validateQuestion(q: Pick<GradableQuestion, "kind" | "options" | "correct">): string | null {
  const optionIds = new Set(q.options.map((o) => o.id));
  if (q.kind === "single" || q.kind === "multi") {
    if (q.options.length < 2) return "Add at least two options";
    if (optionIds.size !== q.options.length) return "Option ids must be unique";
    if (q.correct.length === 0) return "Mark the correct option";
    if (q.correct.some((c) => !optionIds.has(c))) return "Correct answer must be one of the options";
    if (q.kind === "single" && q.correct.length !== 1) return "A single-choice question has exactly one correct option";
  } else if (q.kind === "true_false") {
    if (q.correct.length !== 1 || !["true", "false"].includes(q.correct[0])) return "Choose true or false as the answer";
  } else if (q.correct.filter((c) => c.trim()).length === 0) {
    return "Add at least one accepted answer";
  }
  return null;
}

/* ─── Seeded ordering (question randomisation) ───────────────────────── */

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic Fisher-Yates shuffle (mulberry32) so a learner sees the same order across reloads of one attempt. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  let a = hashSeed(seed);
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* ─── Analytics ───────────────────────────────────────────────────────── */

export interface FunnelInput {
  started: boolean;
  progress_pct: number;
  completed: boolean;
}
export interface Funnel {
  enrolled: number;
  started: number;
  halfway: number;
  completed: number;
}

export function completionFunnel(rows: readonly FunnelInput[]): Funnel {
  return {
    enrolled: rows.length,
    started: rows.filter((r) => r.started || r.progress_pct > 0 || r.completed).length,
    halfway: rows.filter((r) => r.progress_pct >= 50 || r.completed).length,
    completed: rows.filter((r) => r.completed).length,
  };
}

/** For learners who have not finished: which lesson they are stuck on (first incomplete in order). Counts per lesson id, highest first. */
export function dropOff(orderedLessonIds: readonly string[], incompleteLearners: ReadonlyArray<ReadonlySet<string>>): Array<{ lesson_id: string; learners: number }> {
  const counts = new Map<string, number>();
  for (const done of incompleteLearners) {
    const stuck = orderedLessonIds.find((id) => !done.has(id));
    if (stuck) counts.set(stuck, (counts.get(stuck) ?? 0) + 1);
  }
  return [...counts.entries()].map(([lesson_id, learners]) => ({ lesson_id, learners })).sort((a, b) => b.learners - a.learners || orderedLessonIds.indexOf(a.lesson_id) - orderedLessonIds.indexOf(b.lesson_id));
}

/** Move an item one step within an ordered id list. Returns the new order (unchanged at the edges). */
export function moveInOrder(ids: readonly string[], id: string, direction: "up" | "down"): string[] {
  const out = [...ids];
  const i = out.indexOf(id);
  if (i === -1) return out;
  const j = direction === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/* ─── AI outline (shape check for drafts) ───────────────────────────── */

export interface OutlineLesson {
  title: string;
  kind: LessonKind;
  summary?: string;
  duration_min?: number;
}
export interface CourseOutline {
  title: string;
  summary: string;
  sections: Array<{ title: string; lessons: OutlineLesson[] }>;
}

/** Coerce a model reply into a bounded outline, or null when unusable. */
export function coerceOutline(v: unknown): CourseOutline | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const str = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");
  const title = str(o.title, 160);
  if (!title || !Array.isArray(o.sections)) return null;
  const sections = o.sections
    .slice(0, 12)
    .map((s) => {
      const so = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
      const lessons = (Array.isArray(so.lessons) ? so.lessons : [])
        .slice(0, 15)
        .map((l) => {
          const lo = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
          const dur = Number(lo.duration_min);
          return { title: str(lo.title, 160), kind: pick(LESSON_KINDS, lo.kind, "text"), summary: str(lo.summary, 600) || undefined, duration_min: Number.isFinite(dur) && dur > 0 ? Math.min(600, Math.round(dur)) : undefined };
        })
        .filter((l) => l.title);
      return { title: str(so.title, 160), lessons };
    })
    .filter((s) => s.title && s.lessons.length > 0);
  if (sections.length === 0) return null;
  return { title, summary: str(o.summary, 600), sections };
}

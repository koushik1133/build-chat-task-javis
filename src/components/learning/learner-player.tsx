"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Award, CheckCircle2, Circle, Download, FileText, Lock, PlayCircle, Upload } from "lucide-react";
import { useFormat, useLocale, useT, useTn } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import type { Locale, TVars } from "@/lib/i18n/core";
import type { MessageKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Markdown } from "@/components/markdown";
import { cn } from "@/lib/utils";
import type { LearnerLesson, LearnerOutline } from "@/lib/learning/learner";

/**
 * Lesson player shared by the client portal (/p/c/<token>/learn/<enrolment>) and
 * the in-app training view (/learning/training/<enrolment>). Everything goes
 * through `apiBase`, which enforces access, drip locks and attempt limits.
 */

type Answers = Record<string, string[] | string>;

const ERRORS: Partial<Record<string, MessageKey>> = {
  not_found: "public.learn.player.linkExpired",
  membership_inactive: "public.learn.player.membershipInactive",
  no_access: "public.learn.player.noAccess",
  lesson_locked: "public.learn.player.err.lessonLocked",
  quiz_required: "public.learn.player.err.quizRequired",
  assignment_required: "public.learn.player.err.assignmentRequired",
  no_attempts_left: "public.learn.player.err.noAttempts",
  empty_submission: "public.learn.player.err.emptySubmission",
  already_passed: "public.learn.player.err.alreadyPassed",
  awaiting_review: "public.learn.player.err.awaitingReview",
};

interface Tr {
  t: (key: MessageKey, vars?: TVars) => string;
  locale: Locale;
}

async function call<T>({ t, locale }: Tr, fallback: MessageKey, url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => null)) as (T & { error?: string; detail?: unknown }) | null;
  if (!res.ok) throw new LocalizedError(publicErrorText(t, locale, res.status, data, ERRORS, res.status === 404 ? "public.learn.player.linkExpired" : fallback));
  return data as T;
}

export function LearnerPlayer({ apiBase, backHref, backLabel }: { apiBase: string; backHref: string; backLabel: string }) {
  const t = useT();
  const f = useFormat();
  const locale = useLocale();
  const [outline, setOutline] = useState<LearnerOutline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lessonId, setLessonId] = useState<string | null>(null);
  const [lesson, setLesson] = useState<LearnerLesson | null>(null);
  const [lessonError, setLessonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const loadOutline = useCallback(async () => {
    try {
      const r = await call<{ outline: LearnerOutline }>({ t, locale }, "public.learn.player.loadFailed", apiBase);
      setOutline(r.outline);
      return r.outline;
    } catch (e) {
      setError(localizedMessage(e, t("public.learn.player.loadFailed")));
      return null;
    }
  }, [apiBase, t, locale]);

  const openLesson = useCallback(
    async (id: string) => {
      setLessonId(id);
      setLesson(null);
      setLessonError(null);
      setNotice(null);
      try {
        const r = await call<{ lesson: LearnerLesson }>({ t, locale }, "public.learn.player.lessonFailed", `${apiBase}?lesson=${encodeURIComponent(id)}`);
        setLesson(r.lesson);
        requestAnimationFrame(() => headingRef.current?.focus());
      } catch (e) {
        setLessonError(localizedMessage(e, t("public.learn.player.lessonFailed")));
      }
    },
    [apiBase, t, locale]
  );

  useEffect(() => {
    void (async () => {
      const o = await loadOutline();
      if (!o) return;
      const first = o.sections.flatMap((s) => s.lessons).find((l) => l.unlocked && !l.completed) ?? o.sections.flatMap((s) => s.lessons).find((l) => l.unlocked);
      if (first) void openLesson(first.id);
    })();
  }, [loadOutline, openLesson]);

  async function act(body: Record<string, unknown>): Promise<{ quiz?: { score_pct: number; passed: boolean; attempts_remaining: number | null } } | null> {
    setBusy(true);
    setNotice(null);
    try {
      const r = await call<{ outline: LearnerOutline; quiz?: { score_pct: number; passed: boolean; attempts_remaining: number | null } }>({ t, locale }, "public.learn.player.saveFailed", apiBase, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setOutline(r.outline);
      return r;
    } catch (e) {
      setNotice({ tone: "error", text: localizedMessage(e, t("public.learn.player.saveFailed")) });
      return null;
    } finally {
      setBusy(false);
    }
  }

  const all = outline?.sections.flatMap((s) => s.lessons) ?? [];
  const idx = lessonId ? all.findIndex((l) => l.id === lessonId) : -1;
  const next = idx >= 0 ? all.slice(idx + 1).find((l) => l.unlocked) : undefined;

  async function complete() {
    if (!lesson) return;
    const r = await act({ action: "complete", lesson_id: lesson.id });
    if (r) {
      setLesson({ ...lesson, completed: true });
      setNotice({ tone: "success", text: t("public.learn.player.lessonComplete") });
    }
  }

  if (error) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <h1 className="sr-only">{t("public.learn.player.unavailable")}</h1>
        <ErrorState message={error} />
        <Link href={backHref} className="mt-4 inline-flex min-h-11 items-center gap-1 text-sm text-primary underline-offset-4 hover:underline">{backLabel}</Link>
      </div>
    );
  }
  if (!outline) return <Loading label={t("public.learn.player.loading")} className="py-16" />;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:py-8">
      <Link href={backHref} className="inline-flex min-h-11 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
        <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden /> {backLabel}
      </Link>
      <header className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-balance text-2xl font-semibold tracking-tight">{outline.course.title}</h1>
          {outline.course.summary && <p className="mt-1 text-sm text-muted-foreground">{outline.course.summary}</p>}
        </div>
        <div className="w-full sm:w-64">
          <div className="flex justify-between text-xs text-muted-foreground"><span>{t("public.learn.player.progress")}</span><span className="tabular-nums">{t("public.learn.player.progressValue", { done: f.number(outline.progress.completed), total: f.number(outline.progress.total), percent: f.number(outline.progress.pct) })}</span></div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label={t("public.learn.player.courseProgress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={outline.progress.pct}>
            <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${outline.progress.pct}%` }} />
          </div>
        </div>
      </header>

      {!outline.access.ok && <Banner tone="warn" className="mt-4">{outline.access.reason === "membership_inactive" ? t("public.learn.player.membershipInactive") : t("public.learn.player.noAccess")}</Banner>}
      {outline.certificate && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
          <p className="flex items-center gap-2 text-sm"><Award className="h-5 w-5 text-primary" aria-hidden /> {t(outline.certificate.revoked ? "public.learn.player.certificateRevoked" : "public.learn.player.certificateIssued", { number: outline.certificate.number, date: f.date(outline.certificate.issued_at) })}</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" touch><a href={`${apiBase}/certificate`} target="_blank" rel="noopener noreferrer"><Download className="h-4 w-4" aria-hidden /> {t("public.common.downloadPdf")}</a></Button>
            <Button asChild size="sm" variant="outline" touch><a href={outline.certificate.verify_url} target="_blank" rel="noopener noreferrer">{t("public.learn.player.verificationPage")}</a></Button>
          </div>
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <nav aria-label={t("public.learn.player.lessonsLabel")} className="lg:sticky lg:top-4 lg:self-start">
          <ol className="space-y-4">
            {outline.sections.map((s) => (
              <li key={s.id}>
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{s.title}</p>
                <ol className="space-y-0.5">
                  {s.lessons.map((l) => (
                    <li key={l.id}>
                      <button
                        type="button"
                        disabled={!l.unlocked}
                        onClick={() => void openLesson(l.id)}
                        aria-current={l.id === lessonId ? "true" : undefined}
                        className={cn(
                          "flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-9",
                          l.id === lessonId ? "bg-secondary font-medium" : "hover:bg-secondary/60"
                        )}
                      >
                        {l.completed ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden /> : l.unlocked ? <Circle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
                        <span className="min-w-0 flex-1 truncate">{l.title}</span>
                        <span className="sr-only">{l.completed ? t("public.learn.player.completedSr") : l.unlocked ? "" : t("public.learn.player.unlocksSr", { date: f.date(l.unlock_at) })}</span>
                        {!l.unlocked && <span className="shrink-0 text-[11px] text-muted-foreground" aria-hidden>{f.date(l.unlock_at)}</span>}
                      </button>
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </nav>

        <section aria-live="polite" className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-6">
          {lessonError && <ErrorState message={lessonError} />}
          {!lessonError && !lesson && (lessonId ? <Loading label={t("public.learn.player.openingLesson")} /> : <p className="text-sm text-muted-foreground">{t("public.learn.player.chooseLesson")}</p>)}
          {lesson && (
            <article>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{t(`public.learn.kind.${lesson.kind}`)}{lesson.duration_min > 0 ? ` · ${t("public.learn.minutesShort", { count: f.number(lesson.duration_min) })}` : ""}</p>
              <h2 ref={headingRef} tabIndex={-1} className="mt-1 text-xl font-semibold focus:outline-none">{lesson.title}</h2>
              {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mt-3">{notice.text}</Banner>}
              {lesson.video && <VideoFrame video={lesson.video} title={lesson.title} />}
              {lesson.body_md && <div className="mt-4 [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:list-decimal [&_ol]:ps-5 [&_li]:my-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold"><Markdown>{lesson.body_md}</Markdown></div>}
              {lesson.file && (
                <Button asChild variant="outline" className="mt-4" touch>
                  <a href={`${apiBase}/file?lesson=${encodeURIComponent(lesson.id)}`}><FileText className="h-4 w-4" aria-hidden /> {t("public.learn.player.downloadFile", { file: lesson.file.file_name })}</a>
                </Button>
              )}
              {lesson.quiz && <QuizForm key={`${lesson.id}:${lesson.quiz.attempts_used}`} lesson={lesson} busy={busy} onSubmit={async (answers) => {
                const r = await act({ action: "submit_quiz", lesson_id: lesson.id, answers });
                if (r?.quiz) {
                  setNotice({ tone: r.quiz.passed ? "success" : "error", text: r.quiz.passed ? t("public.learn.player.quizPassed", { score: r.quiz.score_pct }) : t(r.quiz.attempts_remaining === 0 ? "public.learn.player.quizFailedLast" : "public.learn.player.quizFailed", { score: r.quiz.score_pct, pass: lesson.quiz?.pass_pct ?? 0 }) });
                  void openLesson(lesson.id);
                }
              }} />}
              {lesson.kind === "assignment" && <AssignmentForm apiBase={apiBase} lesson={lesson} onDone={() => { void loadOutline(); void openLesson(lesson.id); }} />}
              <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                {(lesson.kind === "text" || lesson.kind === "video_url" || lesson.kind === "file") && (
                  lesson.completed ? <p className="inline-flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" aria-hidden /> {t("public.learn.player.completed")}</p>
                  : <Button touch onClick={() => void complete()} disabled={busy || !outline.access.ok}>{t("public.learn.player.markComplete")}</Button>
                )}
                {next && <Button variant="outline" touch onClick={() => void openLesson(next.id)}>{t("public.learn.player.next", { title: next.title.length > 40 ? `${next.title.slice(0, 40)}…` : next.title })}</Button>}
              </div>
            </article>
          )}
        </section>
      </div>
    </div>
  );
}

function VideoFrame({ video, title }: { video: NonNullable<LearnerLesson["video"]>; title: string }) {
  return (
    <div className="mt-4 aspect-video w-full overflow-hidden rounded-lg bg-black">
      {video.provider === "mp4" ? (
        <video src={video.src} controls preload="metadata" className="h-full w-full"><track kind="captions" /></video>
      ) : (
        <iframe src={video.src} title={title} className="h-full w-full" allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" />
      )}
    </div>
  );
}

function QuizForm({ lesson, busy, onSubmit }: { lesson: LearnerLesson; busy: boolean; onSubmit: (a: Answers) => Promise<void> }) {
  const t = useT();
  const tn = useTn();
  const quiz = lesson.quiz;
  const [answers, setAnswers] = useState<Answers>({});
  if (!quiz) return null;
  const locked = quiz.passed || quiz.attempts_remaining === 0;
  const wrong = new Set((quiz.last_attempt?.results ?? []).filter((r) => !r.correct).map((r) => r.question_id));
  const explain = new Map((quiz.last_attempt?.results ?? []).map((r) => [r.question_id, r.explanation]));
  return (
    <form
      className="mt-5 space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(answers);
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t("public.learn.player.passMark", { percent: quiz.pass_pct })} · {quiz.attempts_remaining === null ? t("public.learn.player.unlimitedAttempts") : tn("public.learn.player.attemptsLeft", quiz.attempts_remaining)}
        {quiz.last_attempt ? ` · ${t("public.learn.player.lastScore", { percent: quiz.last_attempt.score_pct })}` : ""}
      </p>
      {quiz.passed && <Banner tone="success">{t("public.learn.player.youPassed")}</Banner>}
      {quiz.questions.map((q, i) => (
        <fieldset key={q.id} className="space-y-2 rounded-lg border border-border p-3" disabled={locked || busy}>
          <legend className="px-1 text-sm font-medium">{i + 1}. {q.prompt} <span className="font-normal text-muted-foreground">{tn("public.learn.player.points", q.points)}</span></legend>
          {q.kind === "short" ? (
            <Input aria-label={t("public.learn.player.answerTo", { number: i + 1 })} value={typeof answers[q.id] === "string" ? (answers[q.id] as string) : ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} maxLength={500} />
          ) : q.kind === "multi" ? (
            q.options.map((o) => {
              const cur = Array.isArray(answers[q.id]) ? (answers[q.id] as string[]) : [];
              return <Checkbox key={o.id} label={o.text} checked={cur.includes(o.id)} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.checked ? [...cur, o.id] : cur.filter((x) => x !== o.id) })} />;
            })
          ) : (
            q.options.map((o) => (
              <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-0">
                <input type="radio" name={`q-${q.id}`} value={o.id} checked={answers[q.id] === o.id} onChange={() => setAnswers({ ...answers, [q.id]: o.id })} className="h-4 w-4 accent-[hsl(var(--primary))]" />
                {o.text}
              </label>
            ))
          )}
          {wrong.has(q.id) && !locked && <p className="text-xs text-destructive">{t("public.learn.player.lastIncorrect")}{explain.get(q.id) ? ` ${explain.get(q.id)}` : ""}</p>}
        </fieldset>
      ))}
      {!locked && <Button type="submit" touch disabled={busy}>{busy ? t("public.common.submitting") : t("public.learn.player.submitAnswers")}</Button>}
    </form>
  );
}

function AssignmentForm({ apiBase, lesson, onDone }: { apiBase: string; lesson: LearnerLesson; onDone: () => void }) {
  const t = useT();
  const f = useFormat();
  const locale = useLocale();
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = lesson.submission;
  const canSubmit = !s || s.status === "needs_revision";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("lesson_id", lesson.id);
      if (text.trim()) fd.set("body", text);
      if (file) fd.set("file", file);
      const res = await fetch(`${apiBase}/submission`, { method: "POST", body: fd });
      const data = (await res.json().catch(() => null)) as { detail?: unknown; error?: string } | null;
      if (!res.ok) throw new LocalizedError(publicErrorText(t, locale, res.status, data, ERRORS, "public.learn.player.uploadFailed"));
      setText("");
      setFile(null);
      onDone();
    } catch (err) {
      setError(localizedMessage(err, t("public.learn.player.uploadFailed")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-5 space-y-3">
      {s && (
        <div className="rounded-lg border border-border p-3 text-sm">
          <p className="font-medium">{s.status === "passed" ? t("public.learn.player.approved") : s.status === "needs_revision" ? t("public.learn.player.needsRevision") : t("public.learn.player.waitingReview")}{s.grade_pct !== null ? ` · ${s.grade_pct}%` : ""}</p>
          <p className="text-xs text-muted-foreground">{t("public.learn.player.submittedOn", { date: f.date(s.submitted_at) })}{s.has_file ? ` · ${t("public.learn.player.fileAttached")}` : ""}</p>
          {s.feedback && <p className="mt-2 whitespace-pre-wrap">{s.feedback}</p>}
        </div>
      )}
      {canSubmit && (
        <form onSubmit={submit} className="space-y-3">
          {error && <Banner tone="error">{error}</Banner>}
          <Field label={t("public.learn.player.yourAnswer")}><Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={20_000} /></Field>
          <Field label={t("public.learn.player.attachFile")} hint={t("public.learn.player.attachHint")}>
            <Input type="file" accept=".pdf,.doc,.docx,.xlsx,.csv,.txt,.png,.jpg,.jpeg,.webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
          <Button type="submit" touch disabled={busy || (!text.trim() && !file)}><Upload className="h-4 w-4" aria-hidden /> {busy ? t("public.learn.player.uploading") : t("public.learn.player.submitAssignment")}</Button>
        </form>
      )}
      {!canSubmit && s?.status === "submitted" && <p className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"><PlayCircle className="h-4 w-4" aria-hidden /> {t("public.learn.player.reviewEmail")}</p>}
    </div>
  );
}

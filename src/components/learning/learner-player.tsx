"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Award, CheckCircle2, Circle, Download, FileText, Lock, PlayCircle, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Markdown } from "@/components/markdown";
import { cn } from "@/lib/utils";
import { LESSON_KIND_LABEL } from "@/lib/learning/pure";
import type { LearnerLesson, LearnerOutline } from "@/lib/learning/learner";

/**
 * Lesson player shared by the client portal (/p/c/<token>/learn/<enrolment>) and
 * the in-app training view (/learning/training/<enrolment>). Everything goes
 * through `apiBase`, which enforces access, drip locks and attempt limits.
 */

type Answers = Record<string, string[] | string>;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => null)) as (T & { error?: string; detail?: unknown }) | null;
  if (!res.ok) {
    const detail = data && typeof data.detail === "string" ? data.detail : null;
    throw new Error(detail ?? (res.status === 404 ? "This link has expired or the course is no longer available." : data?.error ?? "Something went wrong"));
  }
  return data as T;
}

function fmtDate(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(iso));
}

export function LearnerPlayer({ apiBase, backHref, backLabel }: { apiBase: string; backHref: string; backLabel: string }) {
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
      const r = await call<{ outline: LearnerOutline }>(apiBase);
      setOutline(r.outline);
      return r.outline;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the course");
      return null;
    }
  }, [apiBase]);

  const openLesson = useCallback(
    async (id: string) => {
      setLessonId(id);
      setLesson(null);
      setLessonError(null);
      setNotice(null);
      try {
        const r = await call<{ lesson: LearnerLesson }>(`${apiBase}?lesson=${encodeURIComponent(id)}`);
        setLesson(r.lesson);
        requestAnimationFrame(() => headingRef.current?.focus());
      } catch (e) {
        setLessonError(e instanceof Error ? e.message : "Could not open this lesson");
      }
    },
    [apiBase]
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
      const r = await call<{ outline: LearnerOutline; quiz?: { score_pct: number; passed: boolean; attempts_remaining: number | null } }>(apiBase, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setOutline(r.outline);
      return r;
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not save" });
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
      setNotice({ tone: "success", text: "Lesson complete." });
    }
  }

  if (error) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <h1 className="sr-only">Course unavailable</h1>
        <ErrorState message={error} />
        <Link href={backHref} className="mt-4 inline-flex min-h-11 items-center gap-1 text-sm text-primary underline-offset-4 hover:underline">{backLabel}</Link>
      </div>
    );
  }
  if (!outline) return <Loading label="Loading course…" className="py-16" />;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:py-8">
      <Link href={backHref} className="inline-flex min-h-11 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> {backLabel}
      </Link>
      <header className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-balance text-2xl font-semibold tracking-tight">{outline.course.title}</h1>
          {outline.course.summary && <p className="mt-1 text-sm text-muted-foreground">{outline.course.summary}</p>}
        </div>
        <div className="w-full sm:w-64">
          <div className="flex justify-between text-xs text-muted-foreground"><span>Progress</span><span className="tabular-nums">{outline.progress.completed}/{outline.progress.total} · {outline.progress.pct}%</span></div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label="Course progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={outline.progress.pct}>
            <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${outline.progress.pct}%` }} />
          </div>
        </div>
      </header>

      {!outline.access.ok && <Banner tone="warn" className="mt-4">{outline.access.reason === "membership_inactive" ? "Your membership is not active, so lessons are locked. Renew it to continue." : "You no longer have access to this course."}</Banner>}
      {outline.certificate && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
          <p className="flex items-center gap-2 text-sm"><Award className="h-5 w-5 text-primary" aria-hidden /> Certificate {outline.certificate.number}{outline.certificate.revoked ? " (revoked)" : ""} · issued {fmtDate(outline.certificate.issued_at)}</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" touch><a href={`${apiBase}/certificate`} target="_blank" rel="noopener noreferrer"><Download className="h-4 w-4" aria-hidden /> Download PDF</a></Button>
            <Button asChild size="sm" variant="outline" touch><a href={outline.certificate.verify_url} target="_blank" rel="noopener noreferrer">Verification page</a></Button>
          </div>
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <nav aria-label="Lessons" className="lg:sticky lg:top-4 lg:self-start">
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
                        <span className="sr-only">{l.completed ? "(completed)" : l.unlocked ? "" : `(unlocks ${fmtDate(l.unlock_at)})`}</span>
                        {!l.unlocked && <span className="shrink-0 text-[11px] text-muted-foreground" aria-hidden>{fmtDate(l.unlock_at)}</span>}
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
          {!lessonError && !lesson && (lessonId ? <Loading label="Opening lesson…" /> : <p className="text-sm text-muted-foreground">Choose a lesson to begin.</p>)}
          {lesson && (
            <article>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{LESSON_KIND_LABEL[lesson.kind]}{lesson.duration_min > 0 ? ` · ${lesson.duration_min} min` : ""}</p>
              <h2 ref={headingRef} tabIndex={-1} className="mt-1 text-xl font-semibold focus:outline-none">{lesson.title}</h2>
              {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mt-3">{notice.text}</Banner>}
              {lesson.video && <VideoFrame video={lesson.video} title={lesson.title} />}
              {lesson.body_md && <div className="mt-4"><Markdown>{lesson.body_md}</Markdown></div>}
              {lesson.file && (
                <Button asChild variant="outline" className="mt-4" touch>
                  <a href={`${apiBase}/file?lesson=${encodeURIComponent(lesson.id)}`}><FileText className="h-4 w-4" aria-hidden /> Download {lesson.file.file_name}</a>
                </Button>
              )}
              {lesson.quiz && <QuizForm key={`${lesson.id}:${lesson.quiz.attempts_used}`} lesson={lesson} busy={busy} onSubmit={async (answers) => {
                const r = await act({ action: "submit_quiz", lesson_id: lesson.id, answers });
                if (r?.quiz) {
                  setNotice({ tone: r.quiz.passed ? "success" : "error", text: r.quiz.passed ? `Passed with ${r.quiz.score_pct}%.` : `Scored ${r.quiz.score_pct}% — the pass mark is ${lesson.quiz?.pass_pct}%.${r.quiz.attempts_remaining === 0 ? " No attempts left." : ""}` });
                  void openLesson(lesson.id);
                }
              }} />}
              {lesson.kind === "assignment" && <AssignmentForm apiBase={apiBase} lesson={lesson} onDone={() => { void loadOutline(); void openLesson(lesson.id); }} />}
              <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                {(lesson.kind === "text" || lesson.kind === "video_url" || lesson.kind === "file") && (
                  lesson.completed ? <p className="inline-flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" aria-hidden /> Completed</p>
                  : <Button touch onClick={() => void complete()} disabled={busy || !outline.access.ok}>Mark complete</Button>
                )}
                {next && <Button variant="outline" touch onClick={() => void openLesson(next.id)}>Next: {next.title.length > 40 ? `${next.title.slice(0, 40)}…` : next.title}</Button>}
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
        Pass mark {quiz.pass_pct}% · {quiz.attempts_remaining === null ? "unlimited attempts" : `${quiz.attempts_remaining} attempt${quiz.attempts_remaining === 1 ? "" : "s"} left`}
        {quiz.last_attempt ? ` · last score ${quiz.last_attempt.score_pct}%` : ""}
      </p>
      {quiz.passed && <Banner tone="success">You passed this quiz.</Banner>}
      {quiz.questions.map((q, i) => (
        <fieldset key={q.id} className="space-y-2 rounded-lg border border-border p-3" disabled={locked || busy}>
          <legend className="px-1 text-sm font-medium">{i + 1}. {q.prompt} <span className="font-normal text-muted-foreground">({q.points} pt{q.points === 1 ? "" : "s"})</span></legend>
          {q.kind === "short" ? (
            <Input aria-label={`Answer to question ${i + 1}`} value={typeof answers[q.id] === "string" ? (answers[q.id] as string) : ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} maxLength={500} />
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
          {wrong.has(q.id) && !locked && <p className="text-xs text-destructive">Last attempt: incorrect.{explain.get(q.id) ? ` ${explain.get(q.id)}` : ""}</p>}
        </fieldset>
      ))}
      {!locked && <Button type="submit" touch disabled={busy}>{busy ? "Submitting…" : "Submit answers"}</Button>}
    </form>
  );
}

function AssignmentForm({ apiBase, lesson, onDone }: { apiBase: string; lesson: LearnerLesson; onDone: () => void }) {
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
      if (!res.ok) throw new Error(typeof data?.detail === "string" ? data.detail : data?.error ?? "Upload failed");
      setText("");
      setFile(null);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-5 space-y-3">
      {s && (
        <div className="rounded-lg border border-border p-3 text-sm">
          <p className="font-medium">{s.status === "passed" ? "Approved" : s.status === "needs_revision" ? "Needs revision" : "Submitted — waiting for review"}{s.grade_pct !== null ? ` · ${s.grade_pct}%` : ""}</p>
          <p className="text-xs text-muted-foreground">Submitted {fmtDate(s.submitted_at)}{s.has_file ? " · file attached" : ""}</p>
          {s.feedback && <p className="mt-2 whitespace-pre-wrap">{s.feedback}</p>}
        </div>
      )}
      {canSubmit && (
        <form onSubmit={submit} className="space-y-3">
          {error && <Banner tone="error">{error}</Banner>}
          <Field label="Your answer"><Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={20_000} /></Field>
          <Field label="Attach a file" hint="PDF, Word, Excel, CSV, text or image · up to 20 MB">
            <Input type="file" accept=".pdf,.doc,.docx,.xlsx,.csv,.txt,.png,.jpg,.jpeg,.webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
          <Button type="submit" touch disabled={busy || (!text.trim() && !file)}><Upload className="h-4 w-4" aria-hidden /> {busy ? "Uploading…" : "Submit assignment"}</Button>
        </form>
      )}
      {!canSubmit && s?.status === "submitted" && <p className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"><PlayCircle className="h-4 w-4" aria-hidden /> You will get an email when it has been reviewed.</p>}
    </div>
  );
}

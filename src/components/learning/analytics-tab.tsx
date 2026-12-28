"use client";

import { useCallback, useEffect, useState } from "react";
import { BarChart3 } from "lucide-react";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import type { CourseAnalytics } from "@/lib/learning/analytics";
import type { CourseListItem } from "@/lib/learning/courses";
import { api, errText } from "./shared";

export function AnalyticsTab() {
  const [courses, setCourses] = useState<CourseListItem[] | null>(null);
  const [courseId, setCourseId] = useState("");
  const [data, setData] = useState<CourseAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ courses: CourseListItem[] }>("/api/learning/courses")
      .then((r) => {
        setCourses(r.courses);
        const first = r.courses.find((c) => c.enrolled > 0) ?? r.courses[0];
        if (first) setCourseId(first.id);
      })
      .catch((e: unknown) => setError(errText(e, "Could not load courses")));
  }, []);

  const load = useCallback(async () => {
    if (!courseId) return;
    setError(null);
    setData(null);
    try {
      setData((await api<{ analytics: CourseAnalytics }>(`/api/learning/courses/${courseId}/analytics`)).analytics);
    } catch (e) {
      setError(errText(e, "Could not load analytics"));
    }
  }, [courseId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!courses) return <Loading label="Loading courses…" />;
  if (courses.length === 0) return <Empty icon={<BarChart3 className="h-5 w-5" aria-hidden />} title="No courses yet" text="Analytics appear once a course has learners." />;
  const f = data?.funnel;
  const steps = f ? [{ label: "Enrolled", n: f.enrolled }, { label: "Started", n: f.started }, { label: "Halfway", n: f.halfway }, { label: "Completed", n: f.completed }] : [];
  const maxLesson = Math.max(1, ...(data?.lessons.map((l) => l.completed) ?? [1]));
  return (
    <div className="space-y-5">
      <Field label="Course" className="max-w-sm">
        <Select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </Select>
      </Field>
      {!data ? (
        <Loading label="Loading analytics…" />
      ) : (
        <>
          <section aria-labelledby="funnel-h" className="rounded-lg border border-border bg-card p-4">
            <h3 id="funnel-h" className="text-sm font-medium">Completion funnel {data.completion_rate_pct !== null && <span className="font-normal text-muted-foreground">· {data.completion_rate_pct}% complete</span>}</h3>
            <ol className="mt-3 space-y-2">
              {steps.map((s) => {
                const pct = f && f.enrolled > 0 ? Math.round((s.n / f.enrolled) * 100) : 0;
                return (
                  <li key={s.label} className="grid grid-cols-[6rem_minmax(0,1fr)_4rem] items-center gap-2 text-sm">
                    <span>{s.label}</span>
                    <span className="h-3 overflow-hidden rounded bg-secondary" aria-hidden><span className="block h-full rounded bg-primary" style={{ width: `${pct}%` }} /></span>
                    <span className="text-end tabular-nums">{s.n} <span className="sr-only">learners, {pct}%</span></span>
                  </li>
                );
              })}
            </ol>
          </section>
          <div className="grid gap-5 lg:grid-cols-2">
            <section aria-labelledby="quiz-h" className="rounded-lg border border-border bg-card p-4">
              <h3 id="quiz-h" className="text-sm font-medium">Quiz pass rate</h3>
              {data.quizzes.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">This course has no quizzes.</p>
              ) : (
                <TableScroller label="Quiz pass rates" className="mt-2">
                  <table className="w-full text-sm">
                    <thead className={THEAD}><tr><th scope="col" className={TH}>Quiz</th><th scope="col" className={TH}>Attempts</th><th scope="col" className={TH}>Pass rate</th><th scope="col" className={TH}>Avg score</th></tr></thead>
                    <tbody>
                      {data.quizzes.map((q) => (
                        <tr key={q.lesson_id} className="border-t border-border">
                          <td className="px-3 py-2">{q.lesson_title}</td>
                          <td className="px-3 py-2 tabular-nums">{q.attempts}</td>
                          <td className="px-3 py-2 tabular-nums">{q.pass_rate_pct === null ? "—" : `${q.pass_rate_pct}% (${q.passed_learners}/${q.learners})`}</td>
                          <td className="px-3 py-2 tabular-nums">{q.avg_score_pct === null ? "—" : `${q.avg_score_pct}%`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroller>
              )}
            </section>
            <section aria-labelledby="drop-h" className="rounded-lg border border-border bg-card p-4">
              <h3 id="drop-h" className="text-sm font-medium">Where learners stall</h3>
              {data.drop_off.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">No unfinished learners.</p>
              ) : (
                <ol className="mt-2 space-y-1 text-sm">
                  {data.drop_off.map((d, i) => <li key={d.lesson_id} className="flex justify-between gap-2"><span>{i + 1}. {d.lesson_title}</span><span className="tabular-nums text-muted-foreground">{d.learners} stuck</span></li>)}
                </ol>
              )}
            </section>
          </div>
          <section aria-labelledby="lessons-h" className="rounded-lg border border-border bg-card p-4">
            <h3 id="lessons-h" className="text-sm font-medium">Completions by lesson</h3>
            {data.lessons.length === 0 && <p className="mt-2 text-sm text-muted-foreground">This course has no lessons yet.</p>}
            <ol className="mt-3 space-y-1.5">
              {data.lessons.map((l) => (
                <li key={l.lesson_id} className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)_3rem] items-center gap-2 text-sm">
                  <span className="truncate">{l.title}</span>
                  <span className="h-2 overflow-hidden rounded bg-secondary" aria-hidden><span className="block h-full rounded bg-primary/70" style={{ width: `${Math.round((l.completed / maxLesson) * 100)}%` }} /></span>
                  <span className="text-end tabular-nums">{l.completed}</span>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </div>
  );
}

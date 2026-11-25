"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Award, GraduationCap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import type { EnrollmentDTO } from "@/lib/learning/enrollments";

interface Data {
  enrollments: EnrollmentDTO[];
  available: Array<{ id: string; title: string; summary: string | null }>;
}

/** Portal "Courses" tab: enrolled courses with progress, plus courses the contact's membership includes. */
export function LearningTab({ token }: { token: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const base = `/api/p/portal/${encodeURIComponent(token)}/learning`;

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(base);
      if (!res.ok) throw new Error("Could not load your courses.");
      setData((await res.json()) as Data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your courses.");
    }
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  async function join(courseId: string) {
    setBusy(courseId);
    try {
      const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ course_id: courseId }) });
      const d = (await res.json().catch(() => null)) as { enrollment?: { id: string }; detail?: string } | null;
      if (!res.ok || !d?.enrollment) throw new Error(d?.detail ?? "Could not join this course.");
      window.location.href = `/p/c/${encodeURIComponent(token)}/learn/${encodeURIComponent(d.enrollment.id)}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not join this course.");
      setBusy(null);
    }
  }

  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <SkeletonList count={2} itemClassName="h-20" label="Loading your courses…" />;
  if (data.enrollments.length === 0 && data.available.length === 0) return <Empty icon={<GraduationCap className="h-5 w-5" aria-hidden />} title="No courses yet" text="Courses you buy or are given access to appear here." />;
  return (
    <div className="space-y-4">
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {data.enrollments.length > 0 && (
        <ul className="space-y-3">
          {data.enrollments.map((e) => (
            <li key={e.id} className="rounded-lg border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-medium">{e.course_title ?? "Course"}</h3>
                  <p className="text-xs text-muted-foreground">{e.status === "completed" ? "Completed" : `${e.progress_pct}% complete`}</p>
                </div>
                {e.certificate && !e.certificate.revoked && <Pill tone="success"><Award className="h-3 w-3" aria-hidden /> Certificate</Pill>}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label={`${e.course_title ?? "Course"} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={e.progress_pct}>
                <div className="h-full rounded-full bg-primary" style={{ width: `${e.progress_pct}%` }} />
              </div>
              <Button asChild size="sm" className="mt-3" touch>
                <Link href={`/p/c/${encodeURIComponent(token)}/learn/${encodeURIComponent(e.id)}`}>{e.status === "completed" ? "Review course" : e.progress_pct > 0 ? "Continue" : "Start"}</Link>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {data.available.length > 0 && (
        <section aria-labelledby="portal-learning-available">
          <h3 id="portal-learning-available" className="mb-2 text-sm font-medium">Included with your membership</h3>
          <ul className="space-y-2">
            {data.available.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border p-3">
                <div className="min-w-0">
                  <p className="font-medium">{c.title}</p>
                  {c.summary && <p className="text-xs text-muted-foreground">{c.summary}</p>}
                </div>
                <Button size="sm" variant="outline" touch disabled={busy === c.id} onClick={() => void join(c.id)}>{busy === c.id ? "Joining…" : "Start course"}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

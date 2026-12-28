"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Award, GraduationCap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import type { TrainingView } from "@/lib/learning/staff";
import { api, errText, type Notify } from "./shared";

/** "My training": internal courses for the signed-in team member (as their workforce staff profile). */
export function TrainingTab({ notify }: { notify: Notify }) {
  const [data, setData] = useState<TrainingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api<TrainingView>("/api/learning/me"));
    } catch (e) {
      setError(errText(e, "Could not load your training"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function join(courseId: string) {
    setBusy(courseId);
    try {
      const r = await api<{ enrollment: { id: string } }>("/api/learning/me", { method: "POST", body: JSON.stringify({ course_id: courseId }) });
      window.location.href = `/learning/training/${r.enrollment.id}`;
    } catch (e) {
      notify({ tone: "error", text: errText(e, "Could not join the course") });
      setBusy(null);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <Loading label="Loading your training…" />;
  if (!data.staff) return <Empty icon={<GraduationCap className="h-5 w-5" aria-hidden />} title="No staff profile yet" text="Internal training follows your Workforce staff profile. Ask an admin to add you (linked to your login) in Workforce." action={<Button asChild variant="outline" touch><Link href="/workforce">Open Workforce</Link></Button>} />;
  if (data.enrollments.length === 0 && data.available.length === 0) return <Empty icon={<GraduationCap className="h-5 w-5" aria-hidden />} title="No training assigned" text="Internal courses your team publishes will show up here." />;
  return (
    <div className="space-y-5">
      {data.enrollments.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2">
          {data.enrollments.map((e) => (
            <li key={e.id} className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-medium">{e.course_title}</h3>
                {e.certificate && <Pill tone="success"><Award className="h-3 w-3" aria-hidden /> {e.certificate.number}</Pill>}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label={`${e.course_title ?? "Course"} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={e.progress_pct}>
                <div className="h-full rounded-full bg-primary" style={{ width: `${e.progress_pct}%` }} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{e.status === "completed" ? "Completed" : `${e.progress_pct}% complete`}</p>
              <Button asChild size="sm" className="mt-3" touch><Link href={`/learning/training/${e.id}`}>{e.status === "completed" ? "Review" : e.progress_pct > 0 ? "Continue" : "Start"}</Link></Button>
            </li>
          ))}
        </ul>
      )}
      {data.available.length > 0 && (
        <section aria-labelledby="training-available">
          <h3 id="training-available" className="mb-2 text-sm font-medium">Available to you</h3>
          <ul className="space-y-2">
            {data.available.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border p-3">
                <div className="min-w-0"><p className="font-medium">{c.title}</p>{c.summary && <p className="text-xs text-muted-foreground">{c.summary}</p>}</div>
                <Button size="sm" variant="outline" touch disabled={busy === c.id} onClick={() => void join(c.id)}>{busy === c.id ? "Joining…" : "Start"}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

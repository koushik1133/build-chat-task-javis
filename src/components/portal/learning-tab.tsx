"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Award, GraduationCap } from "lucide-react";
import { useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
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
  const t = useT();
  const locale = useLocale();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const base = `/api/p/portal/${encodeURIComponent(token)}/learning`;

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(base);
      if (!res.ok) throw new LocalizedError(t("public.portal.learning.loadFailed"));
      setData((await res.json()) as Data);
    } catch (e) {
      setError(localizedMessage(e, t("public.portal.learning.loadFailed")));
    }
  }, [base, t]);
  useEffect(() => {
    void load();
  }, [load]);

  async function join(courseId: string) {
    setBusy(courseId);
    try {
      const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ course_id: courseId }) });
      const d = (await res.json().catch(() => null)) as { enrollment?: { id: string }; error?: string; detail?: unknown } | null;
      if (!res.ok || !d?.enrollment) throw new LocalizedError(publicErrorText(t, locale, res.status, d, {}, "public.portal.learning.joinFailed"));
      window.location.href = `/p/c/${encodeURIComponent(token)}/learn/${encodeURIComponent(d.enrollment.id)}`;
    } catch (e) {
      setError(localizedMessage(e, t("public.portal.learning.joinFailed")));
      setBusy(null);
    }
  }

  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <SkeletonList count={2} itemClassName="h-20" label={t("public.portal.learning.loading")} />;
  if (data.enrollments.length === 0 && data.available.length === 0) return <Empty icon={<GraduationCap className="h-5 w-5" aria-hidden />} title={t("public.portal.learning.noneTitle")} text={t("public.portal.learning.noneText")} />;
  return (
    <div className="space-y-4">
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {data.enrollments.length > 0 && (
        <ul className="space-y-3">
          {data.enrollments.map((e) => (
            <li key={e.id} className="rounded-lg border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-medium">{e.course_title ?? t("public.learn.course")}</h3>
                  <p className="text-xs text-muted-foreground">{e.status === "completed" ? t("public.portal.learning.completed") : t("public.portal.learning.percentComplete", { percent: e.progress_pct })}</p>
                </div>
                {e.certificate && !e.certificate.revoked && <Pill tone="success"><Award className="h-3 w-3" aria-hidden /> {t("public.learn.certificate")}</Pill>}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label={t("public.portal.learning.progressOf", { course: e.course_title ?? t("public.learn.course") })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={e.progress_pct}>
                <div className="h-full rounded-full bg-primary" style={{ width: `${e.progress_pct}%` }} />
              </div>
              <Button asChild size="sm" className="mt-3" touch>
                <Link href={`/p/c/${encodeURIComponent(token)}/learn/${encodeURIComponent(e.id)}`}>{e.status === "completed" ? t("public.portal.learning.review") : e.progress_pct > 0 ? t("public.common.continue") : t("public.portal.learning.start")}</Link>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {data.available.length > 0 && (
        <section aria-labelledby="portal-learning-available">
          <h3 id="portal-learning-available" className="mb-2 text-sm font-medium">{t("public.portal.learning.included")}</h3>
          <ul className="space-y-2">
            {data.available.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border p-3">
                <div className="min-w-0">
                  <p className="font-medium">{c.title}</p>
                  {c.summary && <p className="text-xs text-muted-foreground">{c.summary}</p>}
                </div>
                <Button size="sm" variant="outline" touch disabled={busy === c.id} onClick={() => void join(c.id)}>{busy === c.id ? t("public.portal.learning.joining") : t("public.portal.learning.startCourse")}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

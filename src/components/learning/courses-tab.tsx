"use client";

import { useOrigin } from "@/lib/use-origin";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, Check, Copy, Plus, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Pill, type Tone } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { useDebouncedValue } from "@/components/ui/hooks";
import { fmtMoney } from "@/lib/money/format";
import { VISIBILITY_LABEL, type CourseOutline, type CourseStatus } from "@/lib/learning/pure";
import type { CourseListItem } from "@/lib/learning/courses";
import type { LearningOverview } from "@/lib/learning/analytics";
import { api, errText, type Notify } from "./shared";

const STATUS_TONE: Record<CourseStatus, Tone> = { draft: "warning", published: "success", archived: "neutral" };

export function CoursesTab({ notify }: { notify: Notify }) {
  const origin = useOrigin();
  const [courses, setCourses] = useState<CourseListItem[] | null>(null);
  const [overview, setOverview] = useState<LearningOverview | null>(null);
  const [orgSlug, setOrgSlug] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 250);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ courses: CourseListItem[]; overview: LearningOverview; org_slug: string }>(`/api/learning/courses${dq.trim() ? `?q=${encodeURIComponent(dq.trim())}` : ""}`);
      setCourses(r.courses);
      setOverview(r.overview);
      setOrgSlug(r.org_slug);
    } catch (e) {
      setError(errText(e, "Could not load courses"));
    }
  }, [dq]);
  useEffect(() => {
    void load();
  }, [load]);

  const catalogUrl = `${origin}/learn/${orgSlug}`;
  async function copyCatalog() {
    try {
      await navigator.clipboard.writeText(catalogUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      notify({ tone: "error", text: "Could not copy the link" });
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!courses || !overview) return <Loading label="Loading courses…" />;
  const tiles = [
    { label: "Published courses", value: overview.published },
    { label: "Active learners", value: overview.active_learners },
    { label: "Completions (30 days)", value: overview.completions_30d },
    { label: "Awaiting grading", value: overview.pending_grading },
  ];
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border border-border bg-card p-3">
            <dt className="text-xs text-muted-foreground">{t.label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">{t.value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchField value={q} onChange={setQ} placeholder="Search courses" label="Search courses" className="w-full sm:w-72" />
        <div className="flex flex-wrap gap-2">
          {orgSlug && (
            <Button variant="outline" touch onClick={() => void copyCatalog()} aria-label="Copy the public course catalog link">
              {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Link copied" : "Copy catalog link"}
            </Button>
          )}
          <Button touch onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> New course</Button>
        </div>
      </div>
      {courses.length === 0 ? (
        <Empty icon={<BookOpen className="h-5 w-5" aria-hidden />} title={dq ? "No matching courses" : "No courses yet"} text="Create a course by hand or draft an outline with AI, then add lessons, quizzes and a price." action={dq ? undefined : <Button data-creates touch onClick={() => setCreating(true)}>Create a course</Button>} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {courses.map((c) => (
            <li key={c.id} className="flex flex-col rounded-lg border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="min-w-0 font-semibold"><Link href={`/learning/${c.id}`} className="rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{c.title}</Link></h3>
                <Pill tone={STATUS_TONE[c.status]} className="capitalize">{c.status}</Pill>
              </div>
              {c.summary && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{c.summary}</p>}
              <p className="mt-2 text-xs text-muted-foreground">
                {VISIBILITY_LABEL[c.visibility]} · {c.price ? fmtMoney(c.price.amount_minor, c.price.currency) : c.membership_plan_ids.length > 0 ? "Membership" : "Free"} · {c.lessons} lesson{c.lessons === 1 ? "" : "s"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{c.enrolled} learner{c.enrolled === 1 ? "" : "s"} · {c.completed} completed</p>
              <div className="mt-auto pt-3">
                <Button asChild size="sm" variant="outline" touch><Link href={`/learning/${c.id}`}>Edit course</Link></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <CreateCourseDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            notify({ tone: "success", text: "Course created. Add lessons, then publish." });
            window.location.href = `/learning/${id}`;
          }}
        />
      )}
    </div>
  );
}

function CreateCourseDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [visibility, setVisibility] = useState("public");
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("");
  const [outline, setOutline] = useState<CourseOutline | null>(null);
  const [busy, setBusy] = useState<"draft" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function draft() {
    setBusy("draft");
    setError(null);
    try {
      const r = await api<{ outline: CourseOutline }>("/api/learning/draft", { method: "POST", body: JSON.stringify({ topic: topic.trim(), ...(audience.trim() ? { audience: audience.trim() } : {}) }) });
      setOutline(r.outline);
      if (!title.trim()) setTitle(r.outline.title);
      if (!summary.trim()) setSummary(r.outline.summary);
    } catch (e) {
      setError(errText(e, "Could not draft an outline"));
    } finally {
      setBusy(null);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy("save");
    setError(null);
    try {
      const body = {
        title: title.trim(),
        summary: summary.trim() || null,
        visibility,
        ...(outline ? { outline: { sections: outline.sections.map((s) => ({ title: s.title, lessons: s.lessons.map((l) => ({ title: l.title, kind: l.kind, ...(l.summary ? { summary: l.summary } : {}), ...(l.duration_min ? { duration_min: l.duration_min } : {}) })) })) } } : {}),
      };
      const r = await api<{ course: { id: string } }>("/api/learning/courses", { method: "POST", body: JSON.stringify(body) });
      onCreated(r.course.id);
    } catch (err) {
      setError(errText(err, "Could not create the course"));
      setBusy(null);
    }
  }

  return (
    <Dialog title="New course" description="Start blank or let AI draft the outline — you review everything before learners see it." onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="rounded-lg border border-dashed border-border p-3">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-medium"><Sparkles className="h-4 w-4 text-primary" aria-hidden /> Draft an outline with AI <span className="font-normal text-muted-foreground">(optional, uses AI credits)</span></p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Topic"><Input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={500} placeholder="e.g. Barista fundamentals" /></Field>
            <Field label="Audience"><Input value={audience} onChange={(e) => setAudience(e.target.value)} maxLength={300} placeholder="e.g. new café staff" /></Field>
          </div>
          <Button type="button" variant="outline" size="sm" className="mt-3" touch disabled={topic.trim().length < 3 || busy !== null} onClick={() => void draft()}>{busy === "draft" ? "Drafting…" : "Draft outline"}</Button>
          {outline && (
            <ol className="mt-3 max-h-56 list-decimal space-y-1 overflow-y-auto ps-5 text-sm">
              {outline.sections.map((s, i) => (
                <li key={`${i}-${s.title}`}>
                  <span className="font-medium">{s.title}</span>
                  <ul className="list-disc ps-5 text-muted-foreground">{s.lessons.map((l, j) => <li key={`${j}-${l.title}`}>{l.title} <span className="text-xs">({l.kind})</span></li>)}</ul>
                </li>
              ))}
            </ol>
          )}
        </div>
        <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} /></Field>
        <Field label="Summary"><Textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={2} maxLength={600} /></Field>
        <Field label="Who can take it">
          <Select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            <option value="public">Public — anyone (free or paid)</option>
            <option value="members">Members — included with a membership plan</option>
            <option value="internal">Internal — staff training</option>
          </Select>
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={!title.trim() || busy !== null}>{busy === "save" ? "Creating…" : outline ? "Create from outline" : "Create course"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowLeft, ArrowUp, ExternalLink, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { PageContainer } from "@/components/page-container";
import { fmtMoney } from "@/lib/money/format";
import { LESSON_KIND_LABEL, LESSON_KINDS, parseVideoUrl, type LessonKind } from "@/lib/learning/pure";
import type { CourseDTO, LessonDTO, SectionDTO } from "@/lib/learning/courses";
import type { QuizStaffDTO } from "@/lib/learning/builder";
import { QuizEditor } from "./quiz-editor";
import { api, errText, fmtDay, type Notice } from "./shared";
import { inputMinor } from "@/lib/money/minor";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

interface BuilderData {
  course: CourseDTO;
  sections: SectionDTO[];
  quizzes: QuizStaffDTO[];
  cohorts: Array<{ id: string; name: string; start_date: string }>;
  publish_problems: string[];
  org_slug: string;
}

export function CourseBuilder({ courseId }: { courseId: string }) {
  const [data, setData] = useState<BuilderData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editing, setEditing] = useState<LessonDTO | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<BuilderData>(`/api/learning/courses/${courseId}`));
    } catch (e) {
      setError(errText(e, "Could not load the course"));
    }
  }, [courseId]);
  useEffect(() => {
    void load();
  }, [load]);

  const op = useCallback(
    async (body: Record<string, unknown>, ok?: string): Promise<boolean> => {
      try {
        await api(`/api/learning/courses/${courseId}/builder`, { method: "POST", body: JSON.stringify(body) });
        if (ok) setNotice({ tone: "success", text: ok });
        await load();
        return true;
      } catch (e) {
        setNotice({ tone: "error", text: errText(e, "Could not save") });
        return false;
      }
    },
    [courseId, load]
  );

  async function patch(body: Record<string, unknown>, ok: string): Promise<boolean> {
    try {
      await api(`/api/learning/courses/${courseId}`, { method: "PATCH", body: JSON.stringify(body) });
      setNotice({ tone: "success", text: ok });
      await load();
      return true;
    } catch (e) {
      setNotice({ tone: "error", text: errText(e, "Could not save") });
      return false;
    }
  }

  if (error) return <PageContainer wide title="Course"><ErrorState message={error} onRetry={() => { setError(null); void load(); }} /></PageContainer>;
  if (!data) return <PageContainer wide title="Course"><Loading label="Loading course…" /></PageContainer>;
  const c = data.course;
  const landing = `/learn/${data.org_slug}/${c.slug}`;
  const isPublished = c.status === "published";

  return (
    <PageContainer
      wide
      title={c.title}
      eyebrow={<Link href="/learning" className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground sm:min-h-0"><ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden /> All courses</Link>}
      actions={
        <div className="flex flex-wrap gap-2">
          {isPublished && c.visibility !== "internal" && <Button asChild variant="outline" touch><a href={landing} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" aria-hidden /> Landing page</a></Button>}
          {c.status === "draft" && <Button touch onClick={() => void patch({ status: "published" }, "Course published.")} disabled={data.publish_problems.length > 0}>Publish</Button>}
          {isPublished && <Button variant="outline" touch onClick={() => void patch({ status: "draft" }, "Course unpublished.")}>Unpublish</Button>}
          {c.status === "archived" ? (
            <Button variant="outline" touch onClick={() => void patch({ status: "draft" }, "Course restored as a draft.")}>Restore</Button>
          ) : (
            <Button variant="outline" touch onClick={async () => { if (await confirmDialog({ title: `Archive "${c.title}"?`, body: "It leaves the catalog. Learners keep their progress and certificates.", confirmLabel: "Archive", tone: "danger" })) void patch({ status: "archived" }, "Course archived."); }}>Archive</Button>
          )}
        </div>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Pill tone={isPublished ? "success" : c.status === "archived" ? "neutral" : "warning"} className="capitalize">{c.status}</Pill>
        <span className="text-xs text-muted-foreground">/{c.slug}</span>
      </div>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
      {c.status === "draft" && data.publish_problems.length > 0 && (
        <Banner tone="warn">
          Before publishing: <ul className="mt-1 list-disc ps-5">{data.publish_problems.slice(0, 6).map((p) => <li key={p}>{p}</li>)}</ul>
        </Banner>
      )}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Curriculum data={data} op={op} onEdit={setEditing} />
        <div className="space-y-5">
          <SettingsCard course={c} onSave={patch} />
          <PricingCard course={c} op={op} onUnlink={() => patch({ product_id: null }, "Price removed — the course is free.")} />
          <CohortsCard cohorts={data.cohorts} op={op} />
        </div>
      </div>
      {editing && (
        <LessonDialog
          courseId={courseId}
          lesson={editing}
          quiz={data.quizzes.find((q) => q.lesson_id === editing.id) ?? null}
          onClose={() => setEditing(null)}
          onSaved={async () => { await load(); }}
          op={op}
        />
      )}
    </PageContainer>
  );
}

type Op = (body: Record<string, unknown>, ok?: string) => Promise<boolean>;

function Curriculum({ data, op, onEdit }: { data: BuilderData; op: Op; onEdit: (l: LessonDTO) => void }) {
  const [sectionTitle, setSectionTitle] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  return (
    <section aria-labelledby="curriculum-h" className="space-y-4">
      <h2 id="curriculum-h" className="text-base font-semibold">Curriculum</h2>
      {data.sections.length === 0 && <p className="text-sm text-muted-foreground">Add a section, then lessons inside it.</p>}
      <ol className="space-y-4">
        {data.sections.map((s, si) => (
          <li key={s.id} className="rounded-lg border border-border bg-card">
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
              {renaming?.id === s.id ? (
                <form className="flex flex-1 gap-2" onSubmit={async (e) => { e.preventDefault(); if (await op({ op: "update_section", section_id: s.id, title: renaming.title.trim() })) setRenaming(null); }}>
                  <Input aria-label="Section title" value={renaming.title} onChange={(e) => setRenaming({ id: s.id, title: e.target.value })} maxLength={160} />
                  <Button type="submit" size="sm" touch disabled={!renaming.title.trim()}>Save</Button>
                  <Button type="button" size="sm" variant="ghost" touch onClick={() => setRenaming(null)}>Cancel</Button>
                </form>
              ) : (
                <>
                  <h3 className="min-w-0 flex-1 truncate font-medium">{si + 1}. {s.title}</h3>
                  <Button size="icon-sm" variant="ghost" aria-label={`Move section ${s.title} up`} disabled={si === 0} onClick={() => void op({ op: "move_section", section_id: s.id, direction: "up" })}><ArrowUp className="h-4 w-4" aria-hidden /></Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Move section ${s.title} down`} disabled={si === data.sections.length - 1} onClick={() => void op({ op: "move_section", section_id: s.id, direction: "down" })}><ArrowDown className="h-4 w-4" aria-hidden /></Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Rename section ${s.title}`} onClick={() => setRenaming({ id: s.id, title: s.title })}><Pencil className="h-4 w-4" aria-hidden /></Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Delete section ${s.title}`} onClick={async () => { if (await confirmDialog({ title: `Delete "${s.title}"?`, body: `Its ${s.lessons.length} lesson(s) and their progress are deleted too.`, confirmLabel: "Delete", tone: "danger" })) void op({ op: "delete_section", section_id: s.id }, "Section deleted."); }}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </>
              )}
            </div>
            <ol className="divide-y divide-border">
              {s.lessons.map((l, li) => (
                <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{l.title}</span>
                    <span className="ms-2 text-xs text-muted-foreground">{LESSON_KIND_LABEL[l.kind]}{l.duration_min ? ` · ${l.duration_min} min` : ""}{l.drip_days ? ` · day ${l.drip_days}` : ""}</span>
                    {l.is_preview && <Pill tone="info" className="ms-2">preview</Pill>}
                  </span>
                  <Button size="icon-sm" variant="ghost" aria-label={`Move ${l.title} up`} disabled={li === 0} onClick={() => void op({ op: "move_lesson", lesson_id: l.id, direction: "up" })}><ArrowUp className="h-4 w-4" aria-hidden /></Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Move ${l.title} down`} disabled={li === s.lessons.length - 1} onClick={() => void op({ op: "move_lesson", lesson_id: l.id, direction: "down" })}><ArrowDown className="h-4 w-4" aria-hidden /></Button>
                  <Button size="sm" variant="outline" touch onClick={() => onEdit(l)}>Edit</Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Delete ${l.title}`} onClick={async () => { if (await confirmDialog({ title: `Delete "${l.title}"?`, body: "Learner progress on this lesson is removed.", confirmLabel: "Delete", tone: "danger" })) void op({ op: "delete_lesson", lesson_id: l.id }, "Lesson deleted."); }}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </li>
              ))}
            </ol>
            <AddLesson sectionId={s.id} op={op} />
          </li>
        ))}
      </ol>
      <form className="flex flex-wrap gap-2" onSubmit={async (e) => { e.preventDefault(); if (await op({ op: "add_section", title: sectionTitle.trim() })) setSectionTitle(""); }}>
        <Input aria-label="New section title" value={sectionTitle} onChange={(e) => setSectionTitle(e.target.value)} placeholder="New section title" maxLength={160} className="min-w-0 flex-1" />
        <Button type="submit" variant="outline" touch disabled={!sectionTitle.trim()}><Plus className="h-4 w-4" aria-hidden /> Add section</Button>
      </form>
    </section>
  );
}

function AddLesson({ sectionId, op }: { sectionId: string; op: Op }) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<LessonKind>("text");
  return (
    <form className="flex flex-wrap gap-2 border-t border-border px-3 py-2" onSubmit={async (e) => { e.preventDefault(); if (await op({ op: "add_lesson", section_id: sectionId, title: title.trim(), kind })) setTitle(""); }}>
      <Input aria-label="New lesson title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New lesson" maxLength={160} className="min-w-0 flex-1" />
      <Select aria-label="Lesson type" value={kind} onChange={(e) => setKind(e.target.value as LessonKind)} className="w-36">
        {LESSON_KINDS.map((k) => <option key={k} value={k}>{LESSON_KIND_LABEL[k]}</option>)}
      </Select>
      <Button type="submit" size="sm" variant="outline" touch disabled={!title.trim()}><Plus className="h-4 w-4" aria-hidden /> Lesson</Button>
    </form>
  );
}

async function uploadTo(kind: "course" | "lesson", id: string, file: File): Promise<string> {
  const fd = new FormData();
  fd.set("file", file);
  fd.set("entity_kind", kind);
  fd.set("entity_id", id);
  const res = await fetch("/api/attachments", { method: "POST", body: fd });
  const d = (await res.json().catch(() => null)) as { attachment?: { id: string }; detail?: string; error?: string } | null;
  if (!res.ok || !d?.attachment) throw new Error(d?.detail ?? d?.error ?? "Upload failed");
  return d.attachment.id;
}

function LessonDialog({ courseId, lesson, quiz, onClose, onSaved, op }: { courseId: string; lesson: LessonDTO; quiz: QuizStaffDTO | null; onClose: () => void; onSaved: () => Promise<void>; op: Op }) {
  const [title, setTitle] = useState(lesson.title);
  const [kind, setKind] = useState<LessonKind>(lesson.kind);
  const [body, setBody] = useState(lesson.body_md ?? "");
  const [video, setVideo] = useState(lesson.video_url ?? "");
  const [duration, setDuration] = useState(String(lesson.duration_min || ""));
  const [drip, setDrip] = useState(String(lesson.drip_days || ""));
  const [preview, setPreview] = useState(lesson.is_preview);
  const [attachmentId, setAttachmentId] = useState(lesson.attachment_id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const videoBad = kind === "video_url" && video.trim() !== "" && !parseVideoUrl(video.trim());

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const ok = await op({ op: "update_lesson", lesson_id: lesson.id, patch: { title: title.trim(), kind, body_md: body.trim() || null, video_url: kind === "video_url" ? video.trim() || null : null, attachment_id: kind === "file" ? attachmentId : null, duration_min: Math.max(0, Math.round(Number(duration) || 0)), drip_days: Math.max(0, Math.round(Number(drip) || 0)), is_preview: preview } }, "Lesson saved.");
    setBusy(false);
    if (ok && kind !== "quiz") onClose();
  }

  async function onFile(f: File | undefined) {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      setAttachmentId(await uploadTo("lesson", lesson.id, f));
    } catch (err) {
      setError(errText(err, "Upload failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Edit lesson`} description={lesson.title} onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} /></Field>
          <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value as LessonKind)}>{LESSON_KINDS.map((k) => <option key={k} value={k}>{LESSON_KIND_LABEL[k]}</option>)}</Select></Field>
        </div>
        {kind === "video_url" && <Field label="Video link" hint="https YouTube, Vimeo or Loom link, or a direct .mp4 file" error={videoBad ? "This link is not on the allowed list" : null}><Input type="url" value={video} onChange={(e) => setVideo(e.target.value)} maxLength={2000} placeholder="https://www.youtube.com/watch?v=…" /></Field>}
        {kind === "file" && (
          <Field label="File" hint={attachmentId ? "A file is attached. Upload another to replace it." : "PDF, Word, Excel, CSV, text or image · up to 20 MB"}>
            <Input type="file" onChange={(e) => void onFile(e.target.files?.[0])} />
          </Field>
        )}
        <Field label={kind === "assignment" ? "Instructions (Markdown)" : kind === "quiz" ? "Intro (Markdown, optional)" : "Content (Markdown)"}><Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={kind === "text" ? 10 : 4} maxLength={60_000} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Duration (min)"><Input type="number" min={0} max={1440} value={duration} onChange={(e) => setDuration(e.target.value)} /></Field>
          <Field label="Unlock after (days)" hint="0 = immediately"><Input type="number" min={0} max={730} value={drip} onChange={(e) => setDrip(e.target.value)} /></Field>
          <div className="flex items-end pb-2"><Checkbox checked={preview} onChange={(e) => setPreview(e.target.checked)} label="Free preview" /></div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>{kind === "quiz" ? "Done" : "Cancel"}</Button>
          <Button type="submit" touch disabled={busy || !title.trim() || videoBad}>{busy ? "Saving…" : "Save lesson"}</Button>
        </DialogFooter>
      </form>
      {kind === "quiz" && lesson.kind === "quiz" && (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-semibold">Questions</h3>
          <QuizEditor courseId={courseId} lessonId={lesson.id} quiz={quiz} onSaved={() => void onSaved()} />
        </div>
      )}
      {kind === "quiz" && lesson.kind !== "quiz" && <p className="mt-3 text-sm text-muted-foreground">Save the lesson as a quiz first, then add questions.</p>}
    </Dialog>
  );
}

function SettingsCard({ course, onSave }: { course: CourseDTO; onSave: (b: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const [title, setTitle] = useState(course.title);
  const [summary, setSummary] = useState(course.summary ?? "");
  const [desc, setDesc] = useState(course.description_md ?? "");
  const [visibility, setVisibility] = useState<string>(course.visibility);
  const [level, setLevel] = useState(course.level ?? "");
  const [selfEnroll, setSelfEnroll] = useState(course.allow_self_enroll);
  const [cert, setCert] = useState(course.certificate_enabled);
  const [certTitle, setCertTitle] = useState(course.certificate_title ?? "");
  const [planIds, setPlanIds] = useState<string[]>(course.membership_plan_ids);
  const [plans, setPlans] = useState<Array<{ id: string; name: string; active: boolean }>>([]);
  const [busy, setBusy] = useState(false);
  const [coverErr, setCoverErr] = useState<string | null>(null);

  useEffect(() => {
    api<{ plans: Array<{ id: string; name: string; active: boolean }> }>("/api/memberships/plans").then((r) => setPlans(r.plans)).catch(() => undefined);
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    await onSave({ title: title.trim(), summary: summary.trim() || null, description_md: desc.trim() || null, visibility, level: level.trim() || null, allow_self_enroll: selfEnroll, certificate_enabled: cert, certificate_title: certTitle.trim() || null, membership_plan_ids: planIds }, "Settings saved.");
    setBusy(false);
  }

  async function cover(f: File | undefined) {
    if (!f) return;
    setCoverErr(null);
    try {
      const id = await uploadTo("course", course.id, f);
      await onSave({ cover_attachment_id: id }, "Cover updated.");
    } catch (err) {
      setCoverErr(errText(err, "Upload failed"));
    }
  }

  return (
    <section aria-labelledby="settings-h" className="rounded-lg border border-border bg-card p-4">
      <h2 id="settings-h" className="mb-3 text-base font-semibold">Settings</h2>
      <form onSubmit={save} className="space-y-3">
        <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} /></Field>
        <Field label="Summary"><Textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={2} maxLength={600} /></Field>
        <Field label="Description (Markdown)"><Textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={4} maxLength={40_000} /></Field>
        <Field label="Who can take it">
          <Select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            <option value="public">Public</option>
            <option value="members">Members only</option>
            <option value="internal">Internal (staff)</option>
          </Select>
        </Field>
        <Field label="Level"><Input value={level} onChange={(e) => setLevel(e.target.value)} maxLength={40} placeholder="e.g. Beginner" /></Field>
        {visibility !== "internal" && plans.length > 0 && (
          <fieldset>
            <legend className="mb-1 text-sm font-medium">Included with membership plans</legend>
            <div className="flex flex-col items-start gap-1">
            {plans.filter((p) => p.active || planIds.includes(p.id)).map((p) => (
              <Checkbox key={p.id} label={p.name} checked={planIds.includes(p.id)} onChange={(e) => setPlanIds(e.target.checked ? [...planIds, p.id] : planIds.filter((x) => x !== p.id))} />
            ))}
            </div>
          </fieldset>
        )}
        <div className="flex flex-col items-start gap-1">
          {visibility === "public" && <Checkbox checked={selfEnroll} onChange={(e) => setSelfEnroll(e.target.checked)} label="Free courses: let people enrol themselves" />}
          <Checkbox checked={cert} onChange={(e) => setCert(e.target.checked)} label="Issue a certificate on completion" />
        </div>
        {cert && <Field label="Certificate title" hint="Defaults to the course title"><Input value={certTitle} onChange={(e) => setCertTitle(e.target.value)} maxLength={160} /></Field>}
        <Field label="Cover image" hint={course.cover_attachment_id ? "A cover is set. Upload another to replace it." : "PNG, JPG or WebP"} error={coverErr}>
          <Input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void cover(e.target.files?.[0])} />
        </Field>
        <Button type="submit" touch disabled={busy || !title.trim()}><Upload className="h-4 w-4" aria-hidden /> {busy ? "Saving…" : "Save settings"}</Button>
      </form>
    </section>
  );
}

function PricingCard({ course, op, onUnlink }: { course: CourseDTO; op: Op; onUnlink: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(workspaceCurrency);
  return (
    <section aria-labelledby="pricing-h" className="rounded-lg border border-border bg-card p-4">
      <h2 id="pricing-h" className="mb-2 text-base font-semibold">Price</h2>
      {course.price ? (
        <div className="space-y-2 text-sm">
          <p><span className="text-xl font-semibold tabular-nums">{fmtMoney(course.price.amount_minor, course.price.currency)}</span> — sold on your storefront. Buyers are enrolled automatically once paid.</p>
          <p className="text-xs text-muted-foreground">Change the price in <Link href="/inventory" className="underline underline-offset-4">Inventory</Link>; make sure the storefront is on in <Link href="/orders" className="underline underline-offset-4">Orders & storefront</Link>.</p>
          <Button size="sm" variant="outline" touch onClick={onUnlink}>Make free</Button>
        </div>
      ) : (
        <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (await op({ op: "create_product", amount_minor: inputMinor(amount, currency.trim().toUpperCase()), currency: currency.trim().toUpperCase() }, "Price set — the course is now on your storefront.")) setAmount(""); }}>
          <p className="text-sm text-muted-foreground">{course.membership_plan_ids.length > 0 ? "Included with a membership." : "Free."} Set a price to sell it on your storefront.</p>
          <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-2">
            <Field label="Price"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="49.00" /></Field>
            <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} /></Field>
          </div>
          <Button type="submit" size="sm" touch disabled={!(Number(amount) > 0) || !/^[A-Za-z]{3}$/.test(currency.trim())}>Set price</Button>
        </form>
      )}
    </section>
  );
}

function CohortsCard({ cohorts, op }: { cohorts: BuilderData["cohorts"]; op: Op }) {
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  return (
    <section aria-labelledby="cohorts-h" className="rounded-lg border border-border bg-card p-4">
      <h2 id="cohorts-h" className="text-base font-semibold">Cohorts</h2>
      <p className="mb-2 text-xs text-muted-foreground">Optional. Learners in a cohort unlock lessons relative to the cohort start date.</p>
      {cohorts.length > 0 && (
        <ul className="mb-3 space-y-1 text-sm">
          {cohorts.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2">
              <span>{c.name} · {fmtDay(`${c.start_date}T00:00:00Z`)}</span>
              <Button size="icon-sm" variant="ghost" aria-label={`Delete cohort ${c.name}`} onClick={() => void op({ op: "delete_cohort", cohort_id: c.id }, "Cohort deleted.")}><Trash2 className="h-4 w-4" aria-hidden /></Button>
            </li>
          ))}
        </ul>
      )}
      <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (await op({ op: "add_cohort", name: name.trim(), start_date: date }, "Cohort added.")) { setName(""); setDate(""); } }}>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. January intake" /></Field>
        <Field label="Start date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Button type="submit" size="sm" variant="outline" touch disabled={!name.trim() || !date}><Plus className="h-4 w-4" aria-hidden /> Add cohort</Button>
      </form>
    </section>
  );
}

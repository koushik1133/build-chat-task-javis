"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, FileText, Send, Sparkles, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill, type Tone } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { majorToMinor, minorToMajor } from "@/lib/money/minor";
import type { AttachmentDTO } from "@/lib/attachments/types";
import {
  HIRED_STAGE,
  RECOMMENDATION_LABELS,
  RECOMMENDATIONS,
  REJECTED_STAGE,
  REJECTION_LABELS,
  REJECTION_REASONS,
  scorecardAverage,
  type AiSummary,
  type ApplicationDTO,
  type CandidateDTO,
  type Criterion,
  type InterviewDTO,
  type OfferDTO,
  type ScorecardView,
  type Stage,
  type TimelineEntry,
} from "@/lib/recruiting/types";
import type { RecruitingMeta } from "./posting-dialog";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

interface Detail {
  application: ApplicationDTO;
  candidate: CandidateDTO | null;
  posting: { id: string; title: string; stages: Stage[]; scorecard_criteria: Criterion[]; booking_type_id: string | null };
  timeline: TimelineEntry[];
  interviews: InterviewDTO[];
  scorecards: ScorecardView;
  offers: OfferDTO[];
  files: AttachmentDTO[];
  access: { can_manage: boolean; can_view_team: boolean; on_panel: boolean; user_id: string };
}

const OFFER_TONE: Record<string, Tone> = { draft: "neutral", sent: "info", accepted: "success", declined: "danger", void: "neutral" };
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—");

export function CandidateDrawer({ applicationId, meta, onClose, onChanged }: { applicationId: string; meta: RecruitingMeta; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setD(await api<Detail>(`/api/recruiting/applications/${applicationId}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the application");
    }
  }, [applicationId]);
  useEffect(() => {
    void load();
  }, [load]);

  const done = (text: string) => {
    setNotice({ tone: "success", text });
    void load();
    onChanged();
  };
  const failed = (e: unknown) => setNotice({ tone: "error", text: e instanceof Error ? e.message : "Something went wrong" });

  const headingId = `cand-${applicationId}`;
  return (
    <Drawer
      labelledBy={headingId}
      onClose={onClose}
      className="sm:max-w-2xl"
      header={
        <div className="min-w-0">
          <h2 id={headingId} className="truncate text-lg font-semibold">{d?.application.candidate_name ?? "Candidate"}</h2>
          {d && (
            <p className="truncate text-sm text-muted-foreground">
              {d.posting.title} · <StatusPill status={d.application.status} /> {d.application.stage !== d.application.status && <span>· {d.posting.stages.find((s) => s.key === d.application.stage)?.label ?? d.application.stage}</span>}
            </p>
          )}
        </div>
      }
    >
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !d ? (
        <Loading label="Loading candidate…" />
      ) : (
        <div className="space-y-6">
          {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
          {d.access.can_manage && d.application.status !== "hired" && <StageControls d={d} onDone={done} onError={failed} />}
          <Profile d={d} />
          <SummarySection d={d} onDone={done} onError={failed} />
          <InterviewSection d={d} meta={meta} onDone={done} onError={failed} />
          <ScorecardSection d={d} onDone={done} onError={failed} />
          {d.access.can_view_team && <OfferSection d={d} onDone={done} onError={failed} />}
          <TimelineSection d={d} onDone={done} onError={failed} />
        </div>
      )}
    </Drawer>
  );
}

type SectionProps = { d: Detail; onDone: (msg: string) => void; onError: (e: unknown) => void };

function Section({ title, icon, children }: { title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold">{icon}{title}</h3>
      {children}
    </section>
  );
}

/* ---------- stage / reject ---------- */

function StageControls({ d, onDone, onError }: SectionProps) {
  const app = d.application;
  const [stage, setStage] = useState(app.stage);
  const [reason, setReason] = useState<string>(REJECTION_REASONS[0]);
  const [note, setNote] = useState("");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const rejecting = stage === REJECTED_STAGE && app.stage !== REJECTED_STAGE;

  async function apply() {
    setBusy(true);
    try {
      await api(`/api/recruiting/applications/${app.id}/stage`, { method: "POST", body: JSON.stringify(rejecting ? { stage, reason, note: note.trim() || null, notify } : { stage }) });
      onDone(rejecting ? "Candidate rejected." : "Stage updated.");
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Field label="Stage">
          <Select value={stage} onChange={(e) => setStage(e.target.value)}>
            {d.posting.stages.filter((s) => s.key !== HIRED_STAGE).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </Select>
        </Field>
        <div className="flex items-end"><Button touch onClick={() => void apply()} disabled={busy || stage === app.stage}>{rejecting ? "Reject" : "Move"}</Button></div>
      </div>
      {rejecting && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Rejection reason" required>
            <Select value={reason} onChange={(e) => setReason(e.target.value)}>
              {REJECTION_REASONS.map((r) => <option key={r} value={r}>{REJECTION_LABELS[r]}</option>)}
            </Select>
          </Field>
          <Field label="Internal note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></Field>
          <Checkbox label="Send the rejection email" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
        </div>
      )}
    </div>
  );
}

/* ---------- profile ---------- */

function Profile({ d }: { d: Detail }) {
  const c = d.candidate;
  const app = d.application;
  return (
    <Section title="Application" icon={<FileText className="h-4 w-4" aria-hidden />}>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Email</dt><dd className="[overflow-wrap:anywhere]">{app.candidate_email}</dd>
        {c?.phone && (<><dt className="text-muted-foreground">Phone</dt><dd>{c.phone}</dd></>)}
        {c?.location && (<><dt className="text-muted-foreground">Location</dt><dd>{c.location}</dd></>)}
        <dt className="text-muted-foreground">Applied</dt><dd>{fmt(app.created_at)} via {app.source}</dd>
        {app.status === "rejected" && app.rejection_reason && (<><dt className="text-muted-foreground">Rejected</dt><dd>{REJECTION_LABELS[app.rejection_reason]}{app.rejection_note ? ` — ${app.rejection_note}` : ""}</dd></>)}
        {Object.entries(app.answers).map(([k, v]) => (
          <div key={k} className="contents"><dt className="text-muted-foreground">{k.replace(/_/g, " ")}</dt><dd className="whitespace-pre-wrap break-words">{String(v)}</dd></div>
        ))}
      </dl>
      {(c?.links.length ?? 0) > 0 && (
        <ul className="flex flex-wrap gap-2 text-sm">
          {c?.links.map((l) => <li key={l}><a href={l} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-2 hover:underline">{l.replace(/^https?:\/\//, "").slice(0, 50)}</a></li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {app.cv_attachment_id && <a className="inline-flex h-8 items-center rounded-md border border-border px-3 text-xs hover:bg-secondary/60" href={`/api/recruiting/applications/${app.id}/cv`}>Download CV</a>}
        {d.access.can_view_team && d.files.filter((f) => f.id !== app.cv_attachment_id).map((f) => (
          <a key={f.id} className="inline-flex h-8 items-center rounded-md border border-border px-3 text-xs hover:bg-secondary/60" href={`/api/attachments/${f.id}`}>{f.file_name}</a>
        ))}
        {!app.cv_attachment_id && d.files.length === 0 && <span className="text-xs text-muted-foreground">No CV uploaded.</span>}
      </div>
      {app.submitted_details && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="font-medium">This application came with different details</p>
          <p className="mt-1">They are not verified, so the candidate&apos;s record was not changed.</p>
          <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[8rem_minmax(0,1fr)]">
            <dt>Name</dt><dd className="break-words"><bdi>{app.submitted_details.full_name}</bdi></dd>
            {app.submitted_details.phone && (<><dt>Phone</dt><dd dir="ltr" className="text-start">{app.submitted_details.phone}</dd></>)}
            {app.submitted_details.location && (<><dt>Location</dt><dd className="break-words"><bdi>{app.submitted_details.location}</bdi></dd></>)}
            {app.submitted_details.links.length > 0 && (<><dt>Links</dt><dd className="break-all">{app.submitted_details.links.join(", ")}</dd></>)}
          </dl>
        </div>
      )}
      {app.cover_letter && (
        <details className="rounded-md border border-border p-2 text-sm">
          <summary className="cursor-pointer font-medium">Cover letter</summary>
          <p className="mt-2 whitespace-pre-wrap break-words">{app.cover_letter}</p>
        </details>
      )}
    </Section>
  );
}

/* ---------- AI summary ---------- */

function SummarySection({ d, onDone, onError }: SectionProps) {
  const [busy, setBusy] = useState(false);
  const s: AiSummary | null = d.application.ai_summary;
  async function run() {
    setBusy(true);
    try {
      await api(`/api/recruiting/applications/${d.application.id}/summary`, { method: "POST" });
      onDone("Draft summary ready.");
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="AI summary" icon={<Sparkles className="h-4 w-4" aria-hidden />}>
      <p className="text-xs text-muted-foreground">A draft to speed up review. It never moves or rejects anyone, ignores personal characteristics and lists what it could not assess.</p>
      {s ? (
        <div className="space-y-2 rounded-md border border-border bg-secondary/20 p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><Pill tone="violet">Draft</Pill>{s.insufficient && <Pill tone="warning">Limited material</Pill>}<span className="text-xs text-muted-foreground">{fmt(d.application.ai_summary_at)}</span></p>
          <p className="whitespace-pre-wrap">{s.summary}</p>
          {s.fit_notes && <p className="whitespace-pre-wrap"><span className="font-medium">Fit notes: </span>{s.fit_notes}</p>}
          {s.strengths.length > 0 && (<div><p className="font-medium">Strengths</p><ul className="list-disc ps-5">{s.strengths.map((x) => <li key={x}>{x}</li>)}</ul></div>)}
          {s.concerns.length > 0 && (<div><p className="font-medium">Questions to explore</p><ul className="list-disc ps-5">{s.concerns.map((x) => <li key={x}>{x}</li>)}</ul></div>)}
          {s.unknowns.length > 0 && (<div><p className="font-medium">Not evidenced in the material</p><ul className="list-disc ps-5">{s.unknowns.map((x) => <li key={x}>{x}</li>)}</ul></div>)}
        </div>
      ) : null}
      <Button variant="outline" size="sm" touch onClick={() => void run()} disabled={busy}>{busy ? "Summarising…" : s ? "Regenerate draft" : "Generate draft summary"}</Button>
    </Section>
  );
}

/* ---------- interviews ---------- */

function InterviewSection({ d, meta, onDone, onError }: SectionProps & { meta: RecruitingMeta }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<string>(d.posting.booking_type_id ? "self_schedule" : "fixed");
  const [typeId, setTypeId] = useState(d.posting.booking_type_id ?? "");
  const [when, setWhen] = useState("");
  const [title, setTitle] = useState("Interview");
  const [location, setLocation] = useState("");
  const [panel, setPanel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const canManage = d.access.can_manage && d.application.status === "active";

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/recruiting/applications/${d.application.id}/interviews`, {
        method: "POST",
        body: JSON.stringify({ title: title.trim() || "Interview", mode, booking_type_id: typeId || null, scheduled_at: mode === "fixed" && when ? new Date(when).toISOString() : null, location: location.trim() || null, interviewer_ids: panel }),
      });
      setOpen(false);
      onDone(mode === "self_schedule" ? "Self-schedule link emailed." : mode === "proposed" ? "Proposed times emailed." : "Interview scheduled and the candidate emailed.");
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }
  async function setStatus(iv: InterviewDTO, status: string) {
    try {
      await api(`/api/recruiting/interviews/${iv.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      onDone(`Interview ${status}.`);
    } catch (err) {
      onError(err);
    }
  }
  const names = new Map(meta.members.map((m) => [m.user_id, m.name]));
  return (
    <Section title="Interviews" icon={<CalendarClock className="h-4 w-4" aria-hidden />}>
      {d.interviews.length === 0 ? <p className="text-sm text-muted-foreground">No interviews yet.</p> : (
        <ul className="space-y-2">
          {d.interviews.map((iv) => (
            <li key={iv.id} className="rounded-md border border-border p-2 text-sm">
              <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{iv.title}</span><StatusPill status={iv.status} /><span className="text-xs text-muted-foreground">{iv.mode.replace("_", " ")}</span></p>
              <p className="text-xs text-muted-foreground">{iv.scheduled_at ? fmt(iv.scheduled_at) : iv.proposed_slots.length ? `Proposed: ${iv.proposed_slots.map((s) => fmt(s)).join(", ")}` : "Waiting for the candidate to pick a time"}</p>
              {iv.interviewer_ids.length > 0 && <p className="text-xs">Panel: {iv.interviewer_ids.map((u) => names.get(u) ?? "Member").join(", ")}</p>}
              {canManage && iv.status === "scheduled" && (
                <div className="mt-1 flex gap-2">
                  <Button variant="outline" size="sm" touch onClick={() => void setStatus(iv, "completed")}>Mark completed</Button>
                  <Button variant="ghost" size="sm" touch onClick={() => void setStatus(iv, "cancelled")}>Cancel</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && !open && <Button data-creates variant="outline" size="sm" touch onClick={() => setOpen(true)}>Schedule interview</Button>}
      {canManage && open && (
        <form onSubmit={create} className="space-y-2 rounded-md border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} /></Field>
            <Field label="How">
              <Select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="self_schedule">Send self-schedule link</option>
                <option value="proposed">Propose open slots</option>
                <option value="fixed">Fixed time</option>
              </Select>
            </Field>
            {mode !== "fixed" && (
              <Field label="Booking type">
                <Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
                  <option value="">— Choose —</option>
                  {meta.booking_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </Field>
            )}
            {mode === "fixed" && <Field label="Date and time" required><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required /></Field>}
            <Field label="Location or video link"><Input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={300} /></Field>
          </div>
          <fieldset>
            <legend className="text-xs font-medium">Interviewers (defaults to the posting panel)</legend>
            <div className="flex flex-wrap gap-x-4">
              {meta.members.map((m) => <Checkbox key={m.user_id} label={m.name} checked={panel.includes(m.user_id)} onChange={(e) => setPanel((p) => (e.target.checked ? [...p, m.user_id] : p.filter((x) => x !== m.user_id)))} />)}
            </div>
          </fieldset>
          <div className="flex gap-2">
            <Button type="submit" size="sm" touch disabled={busy || (mode !== "fixed" && !typeId) || (mode === "fixed" && !when)}>{busy ? "Sending…" : "Send invite"}</Button>
            <Button type="button" variant="ghost" size="sm" touch onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </Section>
  );
}

/* ---------- scorecards ---------- */

function ScorecardSection({ d, onDone, onError }: SectionProps) {
  const view = d.scorecards;
  const mine = view.visible.find((c) => c.interviewer_id === d.access.user_id && c.interview_key === "general");
  const canScore = d.access.can_manage || d.access.on_panel;
  const [ratings, setRatings] = useState<Record<string, string>>(() => Object.fromEntries((mine?.ratings ?? []).map((r) => [r.key, r.rating ? String(r.rating) : ""])));
  const [rec, setRec] = useState<string>(mine?.recommendation ?? "");
  const [notes, setNotes] = useState(mine?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const submitted = mine?.status === "submitted";

  async function save(submit: boolean) {
    setBusy(true);
    try {
      await api(`/api/recruiting/applications/${d.application.id}/scorecards`, {
        method: "POST",
        body: JSON.stringify({ ratings: d.posting.scorecard_criteria.map((c) => ({ key: c.key, rating: ratings[c.key] ? Number(ratings[c.key]) : null })), recommendation: rec || null, notes: notes.trim() || null, submit }),
      });
      onDone(submit ? "Scorecard submitted." : "Draft saved.");
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  const others = view.visible.filter((c) => c.interviewer_id !== d.access.user_id && c.status === "submitted");
  return (
    <Section title="Scorecards" icon={<UserCheck className="h-4 w-4" aria-hidden />}>
      {view.hidden > 0 && <Banner tone="info">{view.hidden} scorecard{view.hidden === 1 ? " is" : "s are"} hidden until you submit your own — feedback stays independent.</Banner>}
      {others.length > 0 && (
        <ul className="space-y-2">
          {others.map((c) => (
            <li key={c.id} className="rounded-md border border-border p-2 text-sm">
              <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{c.interviewer_name ?? "Interviewer"}</span>{c.recommendation && <Pill tone={c.recommendation.endsWith("yes") ? "success" : "danger"}>{RECOMMENDATION_LABELS[c.recommendation]}</Pill>}<span className="text-xs text-muted-foreground">avg {scorecardAverage(c.ratings) ?? "—"}</span></p>
              <ul className="mt-1 grid gap-x-4 text-xs sm:grid-cols-2">{c.ratings.map((r) => <li key={r.key}>{r.label}: {r.rating ?? "—"}</li>)}</ul>
              {c.notes && <p className="mt-1 whitespace-pre-wrap text-xs">{c.notes}</p>}
            </li>
          ))}
        </ul>
      )}
      {canScore && (
        <form onSubmit={(e) => { e.preventDefault(); void save(true); }} className="space-y-2 rounded-md border border-border p-3">
          <p className="text-xs font-medium">{submitted ? "Your submitted scorecard" : "Your scorecard"}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {d.posting.scorecard_criteria.map((c) => (
              <Field key={c.key} label={c.label}>
                <Select value={ratings[c.key] ?? ""} disabled={submitted} onChange={(e) => setRatings((r) => ({ ...r, [c.key]: e.target.value }))}>
                  <option value="">Not rated</option>
                  {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              </Field>
            ))}
            <Field label="Overall recommendation">
              <Select value={rec} disabled={submitted} onChange={(e) => setRec(e.target.value)}>
                <option value="">—</option>
                {RECOMMENDATIONS.map((r) => <option key={r} value={r}>{RECOMMENDATION_LABELS[r]}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Notes"><Textarea value={notes} disabled={submitted} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={5000} /></Field>
          {!submitted && (
            <div className="flex gap-2">
              <Button type="submit" size="sm" touch disabled={busy || !rec}>Submit</Button>
              <Button type="button" variant="outline" size="sm" touch disabled={busy} onClick={() => void save(false)}>Save draft</Button>
            </div>
          )}
        </form>
      )}
    </Section>
  );
}

/* ---------- offer + hire ---------- */

function OfferSection({ d, onDone, onError }: SectionProps) {
  const workspaceCurrency = useWorkspaceCurrency();
  const app = d.application;
  const offer = d.offers.find((o) => o.status === "draft" || o.status === "sent" || o.status === "accepted") ?? d.offers[0] ?? null;
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState("");
  const [salary, setSalary] = useState("");
  const [currency, setCurrency] = useState(workspaceCurrency);
  const [period, setPeriod] = useState("year");
  const [invite, setInvite] = useState("member");
  const [busy, setBusy] = useState(false);
  const canManage = d.access.can_manage;

  async function call(path: string, body: unknown, msg: string) {
    setBusy(true);
    try {
      await api(path, { method: "POST", body: JSON.stringify(body) });
      setOpen(false);
      onDone(msg);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="Offer" icon={<Send className="h-4 w-4" aria-hidden />}>
      {offer ? (
        <div className="space-y-2 rounded-md border border-border p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{offer.title}</span><StatusPill status={offer.status} map={OFFER_TONE} />{offer.document_status && <span className="text-xs text-muted-foreground">e-sign: {offer.document_status}</span>}</p>
          <p className="text-xs text-muted-foreground">{offer.start_date ? `Start ${offer.start_date}` : "Start date open"}{offer.salary_minor != null && offer.currency ? ` · ${offer.currency} ${minorToMajor(offer.salary_minor, offer.currency).toLocaleString()}${offer.salary_period ? ` / ${offer.salary_period}` : ""}` : ""}</p>
          {offer.hired_staff_id && <p className="text-xs">Hired — staff profile and onboarding checklist created.</p>}
          {canManage && (
            <div className="flex flex-wrap gap-2">
              {offer.status === "draft" && <Button size="sm" touch disabled={busy} onClick={() => void call(`/api/recruiting/offers/${offer.id}`, { action: "send" }, "Offer sent for e-signature.")}>Send for signature</Button>}
              {offer.status === "sent" && <Button variant="outline" size="sm" touch disabled={busy} onClick={() => void call(`/api/recruiting/offers/${offer.id}`, { action: "sync" }, "Offer status refreshed.")}>Check signature</Button>}
              {(offer.status === "draft" || offer.status === "sent") && <Button variant="ghost" size="sm" touch disabled={busy} onClick={() => void call(`/api/recruiting/offers/${offer.id}`, { action: "void" }, "Offer voided.")}>Void</Button>}
              {offer.document_id && <a href={`/documents?doc=${offer.document_id}`} className="inline-flex h-8 items-center rounded-md border border-border px-3 text-xs hover:bg-secondary/60">Open document</a>}
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No offer yet.</p>
      )}
      {canManage && app.status === "active" && (!offer || offer.status === "void" || offer.status === "declined") && !open && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" touch onClick={() => setOpen(true)}>Draft offer</Button>
          <Button variant="ghost" size="sm" touch disabled={busy} onClick={() => void call(`/api/recruiting/applications/${app.id}/hire`, { invite_role: null, create_checklist: true }, "Marked hired: staff profile and onboarding checklist created.")}>Mark hired without offer</Button>
        </div>
      )}
      {open && (
        <form onSubmit={(e) => { e.preventDefault(); void call(`/api/recruiting/applications/${app.id}/offers`, { start_date: start || null, salary_minor: salary.trim() ? majorToMinor(Number(salary) || 0, currency.trim().toUpperCase()) : null, currency: salary.trim() ? currency.toUpperCase() : null, salary_period: salary.trim() ? period : null, invite_role: invite || null }, "Offer drafted — review it, then send for signature."); }} className="space-y-2 rounded-md border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Start date"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
            <Field label="Salary"><Input inputMode="decimal" value={salary} onChange={(e) => setSalary(e.target.value)} /></Field>
            <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} /></Field>
            <Field label="Per">
              <Select value={period} onChange={(e) => setPeriod(e.target.value)}><option value="year">year</option><option value="month">month</option><option value="hour">hour</option></Select>
            </Field>
            <Field label="On acceptance, invite to the workspace as">
              <Select value={invite} onChange={(e) => setInvite(e.target.value)}>
                <option value="">Don&apos;t invite</option><option value="member">Member</option><option value="manager">Manager</option><option value="viewer">Viewer</option>
              </Select>
            </Field>
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" touch disabled={busy}>Draft offer</Button>
            <Button type="button" variant="ghost" size="sm" touch onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </Section>
  );
}

/* ---------- timeline ---------- */

const KIND_LABEL: Record<string, string> = { applied: "Applied", stage: "Stage changed", rejected: "Rejected", note: "Note", interview: "Interview", scorecard: "Scorecard submitted", offer: "Offer", hired: "Hired", email: "Email sent", ai: "AI draft" };

function describe(e: TimelineEntry): string {
  const x = e.data;
  if (e.kind === "note") return String(x.text ?? "");
  if (e.kind === "stage" || e.kind === "rejected") return `${String(x.from ?? "")} → ${String(x.to ?? "")}${x.reason ? ` (${String(x.reason).replace(/_/g, " ")})` : ""}`;
  if (e.kind === "offer") return `Offer ${String(x.status ?? "")}`;
  if (e.kind === "interview") return `${String(x.status ?? x.mode ?? "")}`.replace(/_/g, " ");
  if (e.kind === "email") return String(x.template ?? "").replace(/_/g, " ");
  if (e.kind === "hired" && x.error) return `Hire did not complete: ${String(x.error)}`;
  return "";
}

function TimelineSection({ d, onDone, onError }: SectionProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api(`/api/recruiting/applications/${d.application.id}/notes`, { method: "POST", body: JSON.stringify({ text: text.trim() }) });
      setText("");
      onDone("Note added.");
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="Timeline">
      <form onSubmit={add} className="flex gap-2">
        <label className="sr-only" htmlFor={`note-${d.application.id}`}>Add a note</label>
        <Input id={`note-${d.application.id}`} value={text} onChange={(e) => setText(e.target.value)} placeholder="Add an internal note…" maxLength={4000} />
        <Button data-creates type="submit" size="sm" touch disabled={busy || !text.trim()}>Add</Button>
      </form>
      {d.timeline.length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : (
        <ol className="space-y-2 border-s border-border ps-3">
          {d.timeline.map((e) => (
            <li key={e.id} className="text-sm">
              <p><span className="font-medium">{KIND_LABEL[e.kind] ?? e.kind}</span> <span className="text-xs text-muted-foreground">{fmt(e.created_at)}</span></p>
              {describe(e) && <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{describe(e)}</p>}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { api } from "@/components/finance/shared";
import { RATING_SCALES, type CycleDTO, type DirectoryEntry, type ReviewDTO } from "@/lib/people/types";
import { errText, type Me, type Notice } from "./shared";

export function ReviewsTab({ me, people, notify }: { me: Me; people: DirectoryEntry[]; notify: (n: Notice) => void }) {
  const [cycles, setCycles] = useState<CycleDTO[] | null>(null);
  const [reviews, setReviews] = useState<ReviewDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [writing, setWriting] = useState<ReviewDTO | null>(null);
  const [peerFor, setPeerFor] = useState<CycleDTO | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [c, r] = await Promise.all([api<{ cycles: CycleDTO[] }>("/api/people/review-cycles"), api<{ reviews: ReviewDTO[] }>("/api/people/reviews")]);
      setCycles(c.cycles);
      setReviews(r.reviews);
    } catch (e) {
      setError(errText(e, "Could not load reviews"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(c: CycleDTO, action: "launch" | "close") {
    if (action === "close" && !(await confirmDialog({ title: `Close "${c.name}"?`, body: "Pending forms can no longer be submitted. People can then read the submitted reviews about them (peer reviews anonymously).", confirmLabel: "Close cycle" }))) return;
    try {
      await api(`/api/people/review-cycles/${c.id}/${action}`, { method: "POST", body: JSON.stringify({}) });
      notify({ tone: "success", text: action === "launch" ? "Cycle launched — reviewers were notified." : "Cycle closed." });
      void load();
    } catch (e) {
      notify({ tone: "error", text: errText(e, "Could not update the cycle") });
    }
  }

  const toWrite = reviews.filter((r) => r.reviewer_user_id === me.user_id && r.status === "pending");
  const aboutMe = reviews.filter((r) => r.subject_user_id === me.user_id && r.reviewer_user_id !== me.user_id);
  const others = reviews.filter((r) => r.reviewer_user_id !== me.user_id && r.subject_user_id !== me.user_id);
  const mineDone = reviews.filter((r) => r.reviewer_user_id === me.user_id && r.status === "submitted");
  const cycleName = useMemo(() => new Map((cycles ?? []).map((c) => [c.id, c])), [cycles]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!cycles) return <Loading label="Loading reviews…" />;
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">Reviews are visible only to the people taking part (and owners/admins). Your own reviews become readable once a cycle closes.</p>
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Cycles</h2>
          {me.can_manage_team && <Button size="sm" touch onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> New cycle</Button>}
        </div>
        {cycles.length === 0 ? (
          <Empty icon={<Star className="h-5 w-5" aria-hidden />} title="No review cycles" text={me.can_manage_team ? "Create a cycle, then launch it to send self and manager review forms." : "Your admins have not started a review cycle yet."} />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {cycles.map((c) => (
              <li key={c.id} className="space-y-1 rounded-lg border border-border bg-card p-3">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-medium">{c.name}</h3>
                  <StatusPill status={c.status} />
                </div>
                <p className="text-xs text-muted-foreground">{[c.period_start && c.period_end ? `${c.period_start} → ${c.period_end}` : null, `scale 1–${c.rating_scale}`, c.include_peer ? "with peers" : null, c.due_on ? `due ${c.due_on}` : null].filter(Boolean).join(" · ")}</p>
                {c.counts && <p className="text-xs">{c.counts.submitted} of {c.counts.total} submitted</p>}
                {me.can_manage_team && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {c.status !== "closed" && <Button variant="outline" size="sm" touch onClick={() => void act(c, "launch")}>{c.status === "draft" ? "Launch" : "Add missing forms"}</Button>}
                    {c.status === "active" && c.include_peer && <Button data-creates variant="outline" size="sm" touch onClick={() => setPeerFor(c)}>Add peer reviewer</Button>}
                    {c.status === "active" && <Button variant="ghost" size="sm" touch onClick={() => void act(c, "close")}>Close</Button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <ReviewList title="To write" empty="No review forms waiting for you." rows={toWrite} cycles={cycleName} onOpen={setWriting} />
      <ReviewList title="About me" empty="Nothing shared with you yet." rows={aboutMe} cycles={cycleName} onOpen={setWriting} />
      <ReviewList title="Written by me" empty="You have not submitted reviews yet." rows={mineDone} cycles={cycleName} onOpen={setWriting} />
      {others.length > 0 && <ReviewList title={me.is_admin ? "All reviews" : "My reports' self reviews"} empty="" rows={others} cycles={cycleName} onOpen={setWriting} />}
      {creating && <CycleDialog onClose={() => setCreating(false)} onDone={() => { setCreating(false); notify({ tone: "success", text: "Cycle created." }); void load(); }} />}
      {writing && <ReviewDialog review={writing} cycle={cycleName.get(writing.cycle_id) ?? null} me={me} onClose={() => setWriting(null)} onDone={(msg) => { setWriting(null); notify({ tone: "success", text: msg }); void load(); }} />}
      {peerFor && <PeerDialog cycle={peerFor} people={people} me={me} onClose={() => setPeerFor(null)} onDone={() => { setPeerFor(null); notify({ tone: "success", text: "Peer reviewer added." }); void load(); }} />}
    </div>
  );
}

function ReviewList({ title, empty, rows, cycles, onOpen }: { title: string; empty: string; rows: ReviewDTO[]; cycles: Map<string, CycleDTO>; onOpen: (r: ReviewDTO) => void }) {
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium">{r.subject_name ?? "Team member"} <span className="text-xs font-normal text-muted-foreground">· {r.kind} review · {cycles.get(r.cycle_id)?.name ?? "cycle"}</span></p>
                <p className="text-xs text-muted-foreground">{r.kind === "peer" && !r.reviewer_name ? "Peer (anonymous)" : `By ${r.reviewer_name ?? "—"}`}{r.rating != null ? ` · rating ${r.rating}` : ""}</p>
              </div>
              <div className="flex items-center gap-2">
                <Pill tone={r.status === "submitted" ? "success" : "warning"}>{r.status}</Pill>
                <Button variant="outline" size="sm" touch onClick={() => onOpen(r)}>{r.status === "pending" ? "Open" : "Read"}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ReviewDialog({ review, cycle, me, onClose, onDone }: { review: ReviewDTO; cycle: CycleDTO | null; me: Me; onClose: () => void; onDone: (msg: string) => void }) {
  const editable = review.reviewer_user_id === me.user_id && review.status === "pending" && cycle?.status === "active";
  const [answers, setAnswers] = useState<Record<string, string>>(review.answers);
  const [rating, setRating] = useState(review.rating != null ? String(review.rating) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scale = cycle?.rating_scale ?? 5;
  async function save(submit: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/people/reviews/${review.id}`, { method: "PATCH", body: JSON.stringify({ answers, rating: rating ? Number(rating) : null, submit }) });
      onDone(submit ? "Review submitted." : "Draft saved.");
    } catch (e) {
      setError(errText(e, "Could not save the review"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={`${review.kind === "self" ? "Self review" : review.kind === "manager" ? "Manager review" : "Peer review"} — ${review.subject_name ?? "Team member"}`} description={cycle?.name} onClose={onClose} size="lg">
      <form onSubmit={(e) => { e.preventDefault(); void save(true); }} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        {(cycle?.questions ?? []).map((q) => (
          <Field key={q.key} label={q.label}>
            <Textarea value={answers[q.key] ?? ""} onChange={(e) => setAnswers((a) => ({ ...a, [q.key]: e.target.value }))} rows={3} maxLength={5000} readOnly={!editable} />
          </Field>
        ))}
        <Field label={`Overall rating (1–${scale})`}>
          <Select value={rating} onChange={(e) => setRating(e.target.value)} disabled={!editable}>
            <option value="">—</option>
            {Array.from({ length: scale }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Close</Button>
          {editable && <Button type="button" variant="outline" touch disabled={busy} onClick={() => void save(false)}>Save draft</Button>}
          {editable && <Button type="submit" touch disabled={busy || !rating}>Submit</Button>}
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function CycleDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [due, setDue] = useState("");
  const [scale, setScale] = useState("5");
  const [questions, setQuestions] = useState("What went well this period?\nWhat could be improved?\nFocus for the next period");
  const [self, setSelf] = useState(true);
  const [peer, setPeer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/people/review-cycles", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), period_start: start || null, period_end: end || null, due_on: due || null, rating_scale: Number(scale), include_self: self, include_peer: peer, questions: questions.split("\n").map((l) => l.trim()).filter(Boolean).map((label) => ({ label })) }),
      });
      onDone();
    } catch (err) {
      setError(errText(err, "Could not create the cycle"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="New review cycle" onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="H1 performance review" /></Field>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Period start"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Period end"><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          <Field label="Due"><Input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
          <Field label="Rating scale">
            <Select value={scale} onChange={(e) => setScale(e.target.value)}>{RATING_SCALES.map((n) => <option key={n} value={n}>1–{n}</option>)}</Select>
          </Field>
        </div>
        <Field label="Questions" hint="One per line."><Textarea value={questions} onChange={(e) => setQuestions(e.target.value)} rows={4} /></Field>
        <div className="flex flex-wrap gap-4">
          <Checkbox label="Self reviews" checked={self} onChange={(e) => setSelf(e.target.checked)} />
          <Checkbox label="Peer reviews" checked={peer} onChange={(e) => setPeer(e.target.checked)} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button data-creates type="submit" touch disabled={busy || !name.trim()}>Create</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function PeerDialog({ cycle, people, me, onClose, onDone }: { cycle: CycleDTO; people: DirectoryEntry[]; me: Me; onClose: () => void; onDone: () => void }) {
  const [subject, setSubject] = useState(people[0]?.id ?? "");
  const [reviewer, setReviewer] = useState(me.members[0]?.user_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/people/review-cycles/${cycle.id}/peers`, { method: "POST", body: JSON.stringify({ subject_staff_id: subject, reviewer_user_id: reviewer }) });
      onDone();
    } catch (err) {
      setError(errText(err, "Could not add the peer reviewer"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add peer reviewer" description={cycle.name} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Person being reviewed"><Select value={subject} onChange={(e) => setSubject(e.target.value)}>{people.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}</Select></Field>
        <Field label="Peer reviewer"><Select value={reviewer} onChange={(e) => setReviewer(e.target.value)}>{me.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}</Select></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button data-creates type="submit" touch disabled={busy || !subject || !reviewer}>Add</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

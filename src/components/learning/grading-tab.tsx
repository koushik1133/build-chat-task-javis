"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardCheck, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import type { GradingItem } from "@/lib/learning/learner";
import { api, errText, fmtDay, type Notify } from "./shared";

export function GradingTab({ notify }: { notify: Notify }) {
  const [status, setStatus] = useState<"submitted" | "passed" | "needs_revision">("submitted");
  const [rows, setRows] = useState<GradingItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [grading, setGrading] = useState<GradingItem | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await api<{ submissions: GradingItem[] }>(`/api/learning/grading?status=${status}`)).submissions);
    } catch (e) {
      setError(errText(e, "Could not load submissions"));
    }
  }, [status]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <Field label="Show" className="w-48">
        <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="submitted">Waiting for review</option>
          <option value="needs_revision">Sent back</option>
          <option value="passed">Approved</option>
        </Select>
      </Field>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !rows ? (
        <Loading label="Loading submissions…" />
      ) : rows.length === 0 ? (
        <Empty icon={<ClipboardCheck className="h-5 w-5" aria-hidden />} title={status === "submitted" ? "Nothing to grade" : "No submissions"} text="Assignment submissions from learners show up here, oldest first." />
      ) : (
        <ul className="space-y-3">
          {rows.map((s) => (
            <li key={s.id} className="rounded-lg border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">{s.learner_name ?? "Learner"} · {s.lesson_title}</p>
                  <p className="text-xs text-muted-foreground">{s.course_title} · submitted {fmtDay(s.submitted_at)}</p>
                </div>
                {status === "submitted" && <Button size="sm" touch onClick={() => setGrading(s)}>Grade</Button>}
              </div>
              {s.body_md && <p className="mt-2 line-clamp-4 whitespace-pre-wrap text-sm">{s.body_md}</p>}
              {s.attachment_id && (
                <a href={`/api/attachments/${s.attachment_id}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm text-primary underline-offset-4 hover:underline sm:min-h-0">
                  <Paperclip className="h-4 w-4" aria-hidden /> Open attached file
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      {grading && (
        <GradeDialog
          item={grading}
          onClose={() => setGrading(null)}
          onDone={(passed) => {
            setGrading(null);
            notify({ tone: "success", text: passed ? "Approved — the learner has been emailed." : "Sent back with feedback." });
            void load();
          }}
        />
      )}
    </div>
  );
}

function GradeDialog({ item, onClose, onDone }: { item: GradingItem; onClose: () => void; onDone: (passed: boolean) => void }) {
  const [result, setResult] = useState<"passed" | "needs_revision">("passed");
  const [grade, setGrade] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/learning/grading/${item.id}`, { method: "POST", body: JSON.stringify({ status: result, grade_pct: grade.trim() ? Math.max(0, Math.min(100, Math.round(Number(grade) || 0))) : null, feedback: feedback.trim() || null }) });
      onDone(result === "passed");
    } catch (err) {
      setError(errText(err, "Could not save the grade"));
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Grade: ${item.lesson_title ?? "assignment"}`} description={`${item.learner_name ?? "Learner"} · ${item.course_title ?? ""}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Result">
          <Select value={result} onChange={(e) => setResult(e.target.value as typeof result)}>
            <option value="passed">Approve (completes the lesson)</option>
            <option value="needs_revision">Needs revision</option>
          </Select>
        </Field>
        <Field label="Score %" hint="Optional"><Input type="number" min={0} max={100} value={grade} onChange={(e) => setGrade(e.target.value)} /></Field>
        <Field label="Feedback" hint="Emailed to the learner"><Textarea value={feedback} onChange={(e) => setFeedback(e.target.value)} rows={4} maxLength={5000} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save grade"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

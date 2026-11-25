"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { moveInOrder, QUESTION_KINDS, validateQuestion, type QuestionKind } from "@/lib/learning/pure";
import type { QuizStaffDTO } from "@/lib/learning/builder";
import { api, errText } from "./shared";

type Q = QuizStaffDTO["questions"][number] & { key: string };
const KIND_LABEL: Record<QuestionKind, string> = { single: "Single choice", multi: "Multiple choice", true_false: "True / false", short: "Short answer" };

let seq = 0;
const newKey = () => `k${Date.now().toString(36)}${(seq++).toString(36)}`;
const blank = (kind: QuestionKind = "single"): Q => ({ key: newKey(), id: "", kind, prompt: "", options: kind === "single" || kind === "multi" ? [{ id: "a", text: "" }, { id: "b", text: "" }] : [], correct: kind === "true_false" ? ["true"] : [], points: 1, explanation: null });

/** Quiz editor: settings + questions, saved whole through the builder's save_quiz op. */
export function QuizEditor({ courseId, lessonId, quiz, onSaved }: { courseId: string; lessonId: string; quiz: QuizStaffDTO | null; onSaved: () => void }) {
  const [passPct, setPassPct] = useState(String(quiz?.pass_pct ?? 70));
  const [limit, setLimit] = useState(quiz?.attempts_limit ? String(quiz.attempts_limit) : "");
  const [randomize, setRandomize] = useState(quiz?.randomize ?? false);
  const [questions, setQuestions] = useState<Q[]>(quiz?.questions.length ? quiz.questions.map((q) => ({ ...q, key: newKey() })) : [blank()]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const update = (key: string, patch: Partial<Q>) => setQuestions((qs) => qs.map((q) => (q.key === key ? { ...q, ...patch } : q)));

  async function save() {
    setMsg(null);
    for (const [i, q] of questions.entries()) {
      if (!q.prompt.trim()) return setMsg({ tone: "error", text: `Question ${i + 1}: add the question text` });
      const p = validateQuestion({ kind: q.kind, options: q.options.filter((o) => o.text.trim()), correct: q.correct });
      if (p) return setMsg({ tone: "error", text: `Question ${i + 1}: ${p}` });
    }
    setBusy(true);
    try {
      await api(`/api/learning/courses/${courseId}/builder`, {
        method: "POST",
        body: JSON.stringify({
          op: "save_quiz",
          lesson_id: lessonId,
          pass_pct: Math.max(0, Math.min(100, Math.round(Number(passPct) || 0))),
          attempts_limit: limit.trim() ? Math.max(1, Math.min(100, Math.round(Number(limit) || 1))) : null,
          randomize,
          questions: questions.map((q) => ({
            ...(q.id ? { id: q.id } : {}),
            kind: q.kind,
            prompt: q.prompt.trim(),
            options: q.kind === "single" || q.kind === "multi" ? q.options.filter((o) => o.text.trim()).map((o) => ({ id: o.id, text: o.text.trim() })) : [],
            correct: q.correct.map((c) => c.trim()).filter(Boolean),
            points: Math.max(0, Math.min(100, Math.round(q.points) || 0)),
            explanation: q.explanation?.trim() || null,
          })),
        }),
      });
      setMsg({ tone: "success", text: "Quiz saved." });
      onSaved();
    } catch (e) {
      setMsg({ tone: "error", text: errText(e, "Could not save the quiz") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-lg border border-border p-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Pass mark %"><Input type="number" min={0} max={100} value={passPct} onChange={(e) => setPassPct(e.target.value)} /></Field>
        <Field label="Attempts" hint="Blank = unlimited"><Input type="number" min={1} max={100} value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
        <div className="flex items-end pb-2"><Checkbox checked={randomize} onChange={(e) => setRandomize(e.target.checked)} label="Shuffle questions and options" /></div>
      </div>
      <ol className="space-y-3">
        {questions.map((q, i) => (
          <li key={q.key} className="space-y-2 rounded-md border border-border bg-secondary/20 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">Q{i + 1}</span>
              <Select aria-label={`Question ${i + 1} type`} value={q.kind} className="w-44" onChange={(e) => { const k = e.target.value as QuestionKind; const b = blank(k); update(q.key, { kind: k, options: b.options, correct: b.correct }); }}>
                {QUESTION_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </Select>
              <Input aria-label={`Question ${i + 1} points`} type="number" min={0} max={100} value={q.points} onChange={(e) => update(q.key, { points: Number(e.target.value) || 0 })} className="w-20" />
              <span className="text-xs text-muted-foreground">pts</span>
              <div className="ms-auto flex gap-1">
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => setQuestions((qs) => { const order = moveInOrder(qs.map((x) => x.key), q.key, "up"); return order.map((k) => qs.find((x) => x.key === k) as Q); })}><ArrowUp className="h-4 w-4" aria-hidden /></Button>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move question ${i + 1} down`} disabled={i === questions.length - 1} onClick={() => setQuestions((qs) => { const order = moveInOrder(qs.map((x) => x.key), q.key, "down"); return order.map((k) => qs.find((x) => x.key === k) as Q); })}><ArrowDown className="h-4 w-4" aria-hidden /></Button>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Delete question ${i + 1}`} onClick={() => setQuestions((qs) => qs.filter((x) => x.key !== q.key))}><Trash2 className="h-4 w-4" aria-hidden /></Button>
              </div>
            </div>
            <Textarea aria-label={`Question ${i + 1} text`} value={q.prompt} onChange={(e) => update(q.key, { prompt: e.target.value })} rows={2} maxLength={2000} placeholder="Question" />
            {(q.kind === "single" || q.kind === "multi") && (
              <div className="space-y-1.5">
                {q.options.map((o, oi) => (
                  <div key={o.id} className="flex items-center gap-2">
                    <input
                      type={q.kind === "single" ? "radio" : "checkbox"}
                      name={`correct-${q.key}`}
                      aria-label={`Option ${oi + 1} is correct`}
                      checked={q.correct.includes(o.id)}
                      onChange={(e) => update(q.key, { correct: q.kind === "single" ? [o.id] : e.target.checked ? [...q.correct, o.id] : q.correct.filter((c) => c !== o.id) })}
                      className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
                    />
                    <Input aria-label={`Option ${oi + 1}`} value={o.text} onChange={(e) => update(q.key, { options: q.options.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)) })} maxLength={500} />
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove option ${oi + 1}`} disabled={q.options.length <= 2} onClick={() => update(q.key, { options: q.options.filter((x) => x.id !== o.id), correct: q.correct.filter((c) => c !== o.id) })}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                  </div>
                ))}
                {q.options.length < 10 && <Button type="button" size="sm" variant="ghost" onClick={() => update(q.key, { options: [...q.options, { id: newKey().slice(-8), text: "" }] })}><Plus className="h-4 w-4" aria-hidden /> Option</Button>}
                <p className="text-xs text-muted-foreground">Tick the correct option{q.kind === "multi" ? "s" : ""}.</p>
              </div>
            )}
            {q.kind === "true_false" && (
              <Field label="Correct answer" className="w-40">
                <Select value={q.correct[0] ?? "true"} onChange={(e) => update(q.key, { correct: [e.target.value] })}><option value="true">True</option><option value="false">False</option></Select>
              </Field>
            )}
            {q.kind === "short" && (
              <Field label="Accepted answers" hint="One per line; matching ignores case, spacing and trailing punctuation">
                <Textarea value={q.correct.join("\n")} onChange={(e) => update(q.key, { correct: e.target.value.split("\n").slice(0, 20) })} rows={2} />
              </Field>
            )}
            <Field label="Explanation" hint="Shown after a wrong answer"><Input value={q.explanation ?? ""} onChange={(e) => update(q.key, { explanation: e.target.value })} maxLength={2000} /></Field>
          </li>
        ))}
      </ol>
      {msg && <Banner tone={msg.tone} onDismiss={() => setMsg(null)}>{msg.text}</Banner>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" touch onClick={() => setQuestions((qs) => [...qs, blank()])} disabled={questions.length >= 100}><Plus className="h-4 w-4" aria-hidden /> Add question</Button>
        <Button type="button" touch onClick={() => void save()} disabled={busy || questions.length === 0}>{busy ? "Saving…" : "Save quiz"}</Button>
      </div>
    </div>
  );
}

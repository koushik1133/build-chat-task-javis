"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { Loader2, Pencil, RotateCcw, Square } from "lucide-react";
import { Banner, Empty } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/ui/pill";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { RUN_STATUS, isActiveRun, retryRun, runButtons, stopRun, type RunNotice } from "./run-actions";

export type AgentRun = {
  id: string;
  agent_id: string;
  agent_name: string;
  agent_role: string;
  workflow_name: string | null;
  output: string | null;
  status?: string | null;
  error?: string | null;
  created_at: string;
};

export interface RunStep {
  id: string;
  idx: number;
  kind: string;
  name: string | null;
  output: string | null;
}
interface RunDetail {
  steps: RunStep[];
  approvals: Array<{ id: string; tool_name: string; preview: string | null; status: string }>;
}

const POLL_MS = 5_000;
const words = (name: string) => name.replace(/[_.]+/g, " ").trim();

/** One line per step. Bookkeeping notes the runner keeps for itself are left out. */
export function stepLines(steps: readonly RunStep[]): Array<{ id: string; title: string; text: string | null }> {
  return steps
    .filter((s) => s.kind === "tool" || s.kind === "llm" || (s.kind === "note" && s.name === "approval_decision"))
    .map((s) => ({
      id: s.id,
      title: s.kind === "tool" ? `Used ${words(s.name ?? "a tool")}` : s.kind === "llm" ? "Thought about what to do" : "Decision on an approval",
      text: s.kind === "llm" ? null : s.output ? (s.output.length > 400 ? `${s.output.slice(0, 400)}…` : s.output) : null,
    }));
}

/** Steps and waiting approvals of an opened run, read again whenever its status or the list changes. */
function RunSteps({ runId, stamp }: { runId: string; stamp: string }) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`/api/agents/runs/${runId}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: Partial<RunDetail>) => {
        if (!live) return;
        setDetail({ steps: d.steps ?? [], approvals: d.approvals ?? [] });
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [runId, stamp]);

  if (!detail) return <p className="text-xs text-muted-foreground">{failed ? "Could not load the steps." : "Loading steps…"}</p>;
  const lines = stepLines(detail.steps);
  const waiting = detail.approvals.filter((a) => a.status === "pending");
  return (
    <>
      {waiting.length > 0 && (
        <p className="text-xs">
          Waiting for your decision on {waiting.map((a) => words(a.tool_name)).join(", ")}.{" "}
          <Link href="/approvals" className="font-medium underline underline-offset-2">Open approvals</Link>
        </p>
      )}
      {lines.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-medium">Steps</h3>
          <ol className="list-decimal space-y-1 ps-5 text-xs text-muted-foreground">
            {lines.map((l) => (
              <li key={l.id}>
                {l.title}
                {l.text && <span dir="auto" className="block whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

export function RunRow({ run, open, busy, canEdit, stamp, onToggle, onStop, onRetry, onCorrect }: { run: AgentRun; open: boolean; busy: boolean; canEdit: boolean; stamp: string; onToggle: () => void; onStop: () => void; onRetry: () => void; onCorrect: () => void }) {
  const bodyId = useId();
  const status = RUN_STATUS[run.status ?? ""];
  const buttons = runButtons(run.status, canEdit);
  return (
    <li className="rounded-lg border border-border/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="min-h-11 min-w-0 flex-1 rounded text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span className="block truncate text-xs font-medium">{run.agent_name} — {run.workflow_name ?? "Manual"}</span>
          <span className="block text-[11px] text-muted-foreground">{new Date(run.created_at).toLocaleString()}</span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {status && <Pill tone={status.tone}>{status.label}</Pill>}
          {buttons.stop && (
            <Button type="button" size="sm" touch variant="outline" data-creates="" disabled={busy} onClick={onStop} aria-label={`Stop ${run.agent_name}`}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Square className="h-3.5 w-3.5" aria-hidden />}
              {busy ? "Stopping…" : "Stop"}
            </Button>
          )}
          {buttons.retry && (
            <Button type="button" size="sm" touch variant="outline" data-creates="" disabled={busy} onClick={onRetry} aria-label={`Try ${run.agent_name} again`}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : <RotateCcw className="h-3.5 w-3.5" aria-hidden />}
              Try again
            </Button>
          )}
        </div>
      </div>
      {open && (
        <div id={bodyId} className="mt-2 space-y-3">
          {run.status === "failed" && <p className="text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{run.error || "It stopped because of an error."}</p>}
          <RunSteps runId={run.id} stamp={`${run.status}:${isActiveRun(run.status) ? stamp : ""}`} />
          {run.output?.trim() ? (
            <>
              <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{run.output}</pre>
              {canEdit && (
                <Button type="button" size="sm" touch variant="secondary" onClick={onCorrect}>
                  <Pencil className="h-3.5 w-3.5" aria-hidden /> Correct this output
                </Button>
              )}
            </>
          ) : (
            !isActiveRun(run.status) && <p className="text-xs text-muted-foreground">This run has no output.</p>
          )}
        </div>
      )}
    </li>
  );
}

/** Runs of every agent, newest first. While any of them is still going the list is read again every few seconds. */
export function RunHistory({ runs, canEdit, onReload, onCorrect }: { runs: AgentRun[]; canEdit: boolean; onReload: () => Promise<void>; onCorrect: (run: AgentRun) => void }) {
  const confirm = useConfirm();
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<RunNotice | null>(null);
  const [stamp, setStamp] = useState(0);
  const active = runs.some((r) => isActiveRun(r.status));

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setStamp((n) => n + 1);
      void onReload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [active, onReload]);

  async function act(id: string, run: () => Promise<RunNotice>) {
    setBusyId(id);
    setNotice(null);
    setNotice(await run());
    await onReload();
    setBusyId(null);
  }

  async function stop(run: AgentRun) {
    if (!(await confirm({ title: `Stop ${run.agent_name}?`, body: "Anything it has already done stays done. Requests waiting for approval in this run are dropped.", confirmLabel: "Stop the run", cancelLabel: "Let it run", tone: "danger" }))) return;
    await act(run.id, () => stopRun(run.id, run.status === "running"));
  }

  return (
    <section aria-labelledby="run-history" className="space-y-3 rounded-xl border border-border bg-card p-5">
      <h2 id="run-history" className="text-sm font-semibold">Run history</h2>
      <p className="text-xs text-muted-foreground">What your agents did, by themselves or when you ran them. Open a run to see its steps.</p>
      <div aria-live="polite">{notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-0">{notice.text}</Banner>}</div>
      {runs.length === 0 ? (
        <Empty title="No runs yet" text="When an agent works, what it did and how it ended is listed here." />
      ) : (
        <ul className="max-h-[32rem] space-y-2 overflow-y-auto">
          {runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              open={openId === run.id}
              busy={busyId === run.id}
              canEdit={canEdit}
              stamp={String(stamp)}
              onToggle={() => setOpenId((cur) => (cur === run.id ? null : run.id))}
              onStop={() => void stop(run)}
              onRetry={() => void act(run.id, () => retryRun(run.id))}
              onCorrect={() => onCorrect(run)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

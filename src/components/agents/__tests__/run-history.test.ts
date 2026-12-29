import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RUN_STATUS, retryRun, runButtons, stopRun } from "../run-actions";
import { RunHistory, RunRow, stepLines, type AgentRun } from "../run-history";

const noop = () => undefined;
const run = (status: string, over: Partial<AgentRun> = {}): AgentRun => ({ id: "r1", agent_id: "a1", agent_name: "Chaser", agent_role: "sales", workflow_name: null, output: "", status, created_at: "2026-12-20T10:00:00Z", ...over });
const row = (r: AgentRun, canEdit = true, open = false) => renderToStaticMarkup(React.createElement(RunRow, { run: r, open, busy: false, canEdit, stamp: "", onToggle: noop, onStop: noop, onRetry: noop, onCorrect: noop }));
const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

afterEach(() => vi.unstubAllGlobals());

describe("run history", () => {
  it("offers Stop while a run is going and Try again once it failed or was stopped", () => {
    const shown = Object.fromEntries(Object.keys(RUN_STATUS).map((s) => [s, runButtons(s, true)]));
    for (const s of ["queued", "running", "awaiting_approval"]) expect(shown[s], s).toEqual({ stop: true, retry: false });
    for (const s of ["failed", "cancelled"]) expect(shown[s], s).toEqual({ stop: false, retry: true });
    expect(shown.done).toEqual({ stop: false, retry: false });
    expect(runButtons(null, true)).toEqual({ stop: false, retry: false });
  });
  it("shows the status in words, and no actions to people who can only look", () => {
    expect(row(run("awaiting_approval"))).toContain("Waiting for approval");
    expect(row(run("running"))).toContain("Stop Chaser");
    expect(row(run("running"), false)).not.toContain("Stop Chaser");
    expect(row(run("failed"), false)).not.toContain("Try again");
  });
  it("says why a run failed when it is opened", () => {
    expect(row(run("failed", { error: "No email account is connected" }), true, true)).toContain("No email account is connected");
  });
  it("is still there before the first run", () => {
    expect(renderToStaticMarkup(React.createElement(RunHistory, { runs: [], canEdit: true, onReload: async () => undefined, onCorrect: noop }))).toContain("No runs yet");
  });
  it("lists the steps without the runner's own bookkeeping", () => {
    const step = (kind: string, name: string | null, output: string | null) => ({ id: `${kind}-${name}`, idx: 0, kind, name, output });
    expect(stepLines([step("llm", null, "raw"), step("tool", "send_email", "sent"), step("note", "checkpoint", "x")])).toEqual([
      { id: "llm-null", title: "Thought about what to do", text: null },
      { id: "tool-send_email", title: "Used send email", text: "sent" },
    ]);
  });
});

describe("stopping and repeating", () => {
  it("takes a run that finished in the meantime calmly", async () => {
    answer(404, { error: "run not found or already finished" });
    expect(await stopRun("r1", true)).toEqual({ tone: "info", text: "This run had already finished." });
    expect(fetch).toHaveBeenCalledWith("/api/agents/runs/r1", { method: "DELETE" });
  });
  it("says a running one stops after its current step", async () => {
    answer(200, { ok: true });
    expect((await stopRun("r1", true)).text).toMatch(/^Stopping/);
    expect((await stopRun("r1", false)).text).toMatch(/^Stopped/);
  });
  it("queues it again, or passes on why not", async () => {
    answer(202, { runId: "r2" });
    expect((await retryRun("r1")).tone).toBe("success");
    expect(fetch).toHaveBeenCalledWith("/api/agents/runs/r1/retry", { method: "POST" });
    answer(402, { error: "You have no AI credits left." });
    expect(await retryRun("r1")).toEqual({ tone: "error", text: "You have no AI credits left." });
  });
});

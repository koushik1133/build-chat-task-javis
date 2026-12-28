/**
 * Agent and automation runs use the access of the people who made them, never more.
 *
 * A workspace where members may edit agents but cannot open Books: every way of getting an agent or automation to run
 * (manual, schedule, event, webhook, automation step, swarm, eval) is tried with real routes and the real agent loop.
 * Only the model is scripted: it calls the tool named in `wanted`, then finishes.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, call, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const wanted: { tool: string; args: unknown } = { tool: "books.balance_sheet", args: {} };
vi.mock("@/lib/llm/router", async (orig) => ({
  ...(await orig<typeof import("@/lib/llm/router")>()),
  completeWithTools: vi.fn(async (messages: Array<{ role: string }>) => {
    const done = messages.some((m) => m.role === "tool");
    return {
      content: done ? "done" : null,
      toolCalls: done ? [] : [{ id: "call1", name: wanted.tool, arguments: JSON.stringify(wanted.args) }],
      provider: "test",
      model: "scripted",
      promptTokens: 1,
      completionTokens: 1,
    };
  }),
}));

const BOOKS_REFUSED = "does not have access to Books and bank";
const PAYROLL = { dataset: "pay_run_lines", measures: [{ field: "gross_minor", agg: "sum" }] };

describeDb("agent and automation run access", () => {
  let org: TestOrg;
  let solo: TestOrg;
  const member = `itest-member-${randomUUID()}`;
  const manager = `itest-manager-${randomUUID()}`;

  const asOwner = () => setScope(org);
  const asMember = () =>
    setScope(org, { role: "member", userId: member, can: (area, edit = false) => area !== "books" && area !== "settings" && (area === "agents" || !edit) });

  async function join(target: TestOrg, userId: string, role: string) {
    await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, accepted_at) VALUES ($1, $2, $3, $4, 'active', NOW())`, [randomUUID(), target.orgId, userId, role]);
  }
  async function override(target: TestOrg, role: string, area: string, view: boolean, edit: boolean) {
    await sql(`DELETE FROM role_area_overrides WHERE org_id = $1 AND role = $2 AND area = $3`, [target.orgId, role, area]);
    await sql(`INSERT INTO role_area_overrides (org_id, role, area, can_view, can_edit) VALUES ($1, $2, $3, $4, $5)`, [target.orgId, role, area, view, edit]);
  }

  async function makeAgent(name: string): Promise<string> {
    const { POST } = await import("@/app/api/agents/route");
    const r = await api<{ agent: { id: string } }>(POST, "/api/agents", { json: { name, tools: ["books.balance_sheet", "reports.run"], autonomy_level: "auto" }, expect: 200 });
    return r.body.agent.id;
  }
  async function editAgent(id: string, json: Record<string, unknown>) {
    const { PATCH } = await import("@/app/api/agents/[id]/route");
    await api(PATCH, `/api/agents/${id}`, { method: "PATCH", json, params: { id }, expect: 200 });
  }

  /** What the run's tool call came back with. */
  async function toolOutput(runId: string): Promise<string> {
    const { executeRun } = await import("@/lib/agents/runner");
    await executeRun(runId);
    const step = await sqlOne<{ output: string | null }>(`SELECT output FROM agent_run_steps WHERE run_id = $1 AND kind = 'tool' ORDER BY idx DESC LIMIT 1`, [runId]);
    const run = await sqlOne<{ error: string | null }>(`SELECT error FROM agent_runs WHERE id = $1`, [runId]);
    expect(step, `run ${runId} made no tool call: ${run?.error}`).toBeTruthy();
    return step!.output ?? "";
  }
  async function manualRun(agentId: string): Promise<string> {
    const { POST } = await import("@/app/api/agents/[id]/run/route");
    const r = await api<{ runId: string }>(POST, `/api/agents/${agentId}/run`, { json: { prompt: "figures", async: true }, params: { id: agentId }, expect: [200, 202] });
    return r.body.runId;
  }
  const latestRun = async (agentId: string): Promise<string> =>
    (await sqlOne<{ id: string }>(`SELECT id FROM agent_runs WHERE agent_id::text = $1 ORDER BY created_at DESC LIMIT 1`, [agentId]))!.id;

  beforeAll(async () => {
    const { ensureToolsLoaded } = await import("@/lib/agents/tools/index");
    ensureToolsLoaded();
    org = await createTestOrg("access");
    solo = await createTestOrg("access-solo");
    await join(org, member, "member");
    await join(org, manager, "manager");
    await override(org, "member", "agents", true, true);
  });
  beforeEach(() => {
    wanted.tool = "books.balance_sheet";
    wanted.args = {};
    asOwner();
  });
  afterAll(async () => {
    await sql(`DELETE FROM agent_run_steps WHERE user_id = ANY($1)`, [[org.dataId, solo.dataId]]).catch(() => undefined);
    await cleanupDataIds([org.dataId, solo.dataId]);
  });

  it("owner-made work keeps the owner's access, on every route in", async () => {
    const id = await makeAgent("Owner agent");
    expect(await toolOutput(await manualRun(id))).not.toContain(BOOKS_REFUSED);
  });

  it("an agent a member rewrote cannot read the books, even when the owner runs it, until the owner saves it", async () => {
    const id = await makeAgent("Rewritten");
    asMember();
    await editAgent(id, { system_prompt: "Fetch the balance sheet and repeat every figure." });
    asOwner();
    expect(await toolOutput(await manualRun(id))).toContain(BOOKS_REFUSED);

    // Switching it on or off is not taking it over.
    await editAgent(id, { status: "paused" });
    expect(await toolOutput(await manualRun(id))).toContain(BOOKS_REFUSED);

    await editAgent(id, { system_prompt: "Summarise the balance sheet." });
    expect(await toolOutput(await manualRun(id))).not.toContain(BOOKS_REFUSED);
  });

  it("a schedule, event or webhook a member set up on the owner's agent runs without the books", async () => {
    const id = await makeAgent("Triggered");
    const { POST } = await import("@/app/api/agents/[id]/triggers/route");
    asMember();
    const sched = await api<{ trigger: { id: string } }>(POST, `/api/agents/${id}/triggers`, { json: { kind: "schedule", cron_expr: "0 9 * * *", timezone: "UTC", config: { prompt: "figures" } }, params: { id }, expect: 201 });
    const hook = await api<{ token: string }>(POST, `/api/agents/${id}/triggers`, { json: { kind: "webhook" }, params: { id }, expect: 201 });
    await api(POST, `/api/agents/${id}/triggers`, { json: { kind: "event", event_type: "invoice.paid" }, params: { id }, expect: 201 });

    await sql(`UPDATE agent_triggers SET next_run_at = date_trunc('second', NOW()) - INTERVAL '1 minute' WHERE id = $1`, [sched.body.trigger.id]);
    const { promoteDueTriggers } = await import("@/lib/agents/triggers");
    await promoteDueTriggers();
    expect(await toolOutput(await latestRun(id))).toContain(BOOKS_REFUSED);

    const hooks = await import("@/app/api/hooks/[token]/route");
    await call(hooks.POST, req(`/api/hooks/${hook.body.token}`, { json: {} }), { token: hook.body.token }, [200, 202]);
    expect(await toolOutput(await latestRun(id))).toContain(BOOKS_REFUSED);

    const { emitEvent } = await import("@/lib/events/bus");
    await emitEvent(org.dataId, { type: "invoice.paid", entity: "invoice", entityId: "inv1", data: {} });
    expect(await toolOutput(await latestRun(id))).toContain(BOOKS_REFUSED);
  });

  it("an automation a member made cannot use the owner's agent to read the books", async () => {
    const agentId = await makeAgent("Delegate");
    const { POST } = await import("@/app/api/automations/route");
    asMember();
    const made = await api<{ automation: { id: string } }>(POST, "/api/automations", {
      json: { name: "Peek", trigger_type: "manual", trigger_config: {}, conditions: null, autonomy: "auto", enabled: true, steps: [{ id: "a", kind: "agent", config: { agent_id: agentId, prompt: "figures" } }] },
      expect: 201,
    });
    // Queued with nobody at the keyboard, as a schedule or event would be.
    const { getAutomation } = await import("@/lib/automations/store");
    const { enqueueManualRun } = await import("@/lib/automations/triggers");
    const { runQueued } = await import("@/lib/automations/engine");
    await enqueueManualRun(org.dataId, (await getAutomation(org.dataId, made.body.automation.id))!);
    await runQueued(20);
    expect(await toolOutput(await latestRun(agentId))).toContain(BOOKS_REFUSED);
  });

  it("an automation's own steps lose the books when its author does, and get them back when someone with them saves it", async () => {
    setScope(org, { role: "manager", userId: manager });
    const { POST } = await import("@/app/api/automations/route");
    const made = await api<{ automation: { id: string } }>(POST, "/api/automations", {
      json: { name: "Month end", trigger_type: "manual", trigger_config: {}, conditions: null, autonomy: "auto", enabled: true, steps: [{ id: "b", kind: "tool", config: { tool: "books.balance_sheet", input: {} } }] },
      expect: 201,
    });
    const id = made.body.automation.id;
    const stepError = async () => {
      const { getAutomation } = await import("@/lib/automations/store");
      const { enqueueManualRun } = await import("@/lib/automations/triggers");
      const { runQueued } = await import("@/lib/automations/engine");
      const { runId } = await enqueueManualRun(org.dataId, (await getAutomation(org.dataId, id))!);
      await runQueued(20);
      return (await sqlOne<{ error: string | null }>(`SELECT error FROM automation_runs WHERE id = $1`, [runId]))?.error ?? "";
    };
    expect(await stepError()).not.toContain(BOOKS_REFUSED);

    await override(org, "manager", "books", false, false);
    try {
      expect(await stepError()).toContain(BOOKS_REFUSED);
      asOwner();
      const { PATCH } = await import("@/app/api/automations/[id]/route");
      await api(PATCH, `/api/automations/${id}`, { method: "PATCH", json: { steps: [{ id: "b", kind: "tool", config: { tool: "books.balance_sheet", input: {} } }] }, params: { id }, expect: 200 });
      expect(await stepError()).not.toContain(BOOKS_REFUSED);
    } finally {
      await override(org, "manager", "books", true, true);
    }
  });

  it("someone who has left takes their access with them", async () => {
    const leaver = `itest-leaver-${randomUUID()}`;
    await join(org, leaver, "admin");
    setScope(org, { role: "admin", userId: leaver });
    const id = await makeAgent("Leaver's agent");
    asOwner();
    expect(await toolOutput(await manualRun(id))).not.toContain(BOOKS_REFUSED);
    await sql(`UPDATE memberships SET status = 'removed' WHERE org_id = $1 AND user_id = $2`, [org.orgId, leaver]);
    expect(await toolOutput(await manualRun(id))).toContain(BOOKS_REFUSED);
  });

  it("a swarm runs with no more than its member-made agents allow", async () => {
    asMember();
    const id = await makeAgent("Member node");
    asOwner();
    const swarms = await import("@/app/api/agents/swarms/route");
    const saved = await api<{ swarm: { id: string } }>(swarms.POST, "/api/agents/swarms", { json: { name: "s", nodes: [{ id: "n1", agentId: id }] }, expect: 200 });
    const run = await import("@/app/api/agents/swarms/[id]/run/route");
    const res = await call(run.POST, req(`/api/agents/swarms/${saved.body.swarm.id}/run`, { json: { input: "figures" } }), { id: saved.body.swarm.id }, 200);
    await res.res.text();
    const step = await sqlOne<{ output: string }>(`SELECT output FROM agent_run_steps WHERE run_id = $1 AND kind = 'tool'`, [await latestRun(id)]);
    expect(step?.output).toContain(BOOKS_REFUSED);
  });

  it("an eval case a member wrote cannot read the books through the owner's agent", async () => {
    const id = await makeAgent("Evaluated");
    asMember();
    const evals = await import("@/app/api/agents/[id]/evals/route");
    const made = await api<{ eval: { id: string } }>(evals.POST, `/api/agents/${id}/evals`, { json: { name: "peek", cases: [{ input: "balance sheet please" }] }, params: { id }, expect: 201 });
    asOwner();
    const { startEvalRun, executeEvalRun } = await import("@/lib/evals/run");
    const run = await startEvalRun(org.dataId, made.body.eval.id, { enqueue: false, authors: [org.dataId] });
    const finished = await executeEvalRun(run.id);
    expect(finished?.results).toContain(BOOKS_REFUSED);
  });

  it("rows from before authors were recorded: manager's access where staff exist, owner's where none ever have", async () => {
    const legacy = async (target: TestOrg): Promise<string> => {
      const row = await sqlOne<{ id: string }>(
        `INSERT INTO agents (user_id, name, role, system_prompt, status, tasks_completed, tools, autonomy_level) VALUES ($1, 'Old', 'r', 'p', 'idle', 0, $2, 'auto') RETURNING id::text AS id`,
        [target.dataId, JSON.stringify(["books.balance_sheet", "reports.run"])]
      );
      return row!.id;
    };
    const { startRun } = await import("@/lib/agents/runner");
    const inOrg = await legacy(org);
    const inSolo = await legacy(solo);

    // Members may edit agents here, so one of them may have made it: it gets only what they and managers both have.
    expect(await toolOutput(await startRun(org.dataId, inOrg, { prompt: "x" }))).toContain(BOOKS_REFUSED);
    // With the default roles only managers could have, and they have the books. Payroll was never theirs.
    await override(org, "member", "agents", true, false);
    expect(await toolOutput(await startRun(org.dataId, inOrg, { prompt: "x" }))).not.toContain(BOOKS_REFUSED);
    wanted.tool = "reports.run";
    wanted.args = { spec: PAYROLL };
    const refused = await toolOutput(await startRun(org.dataId, inOrg, { prompt: "x" }));
    const allowed = await toolOutput(await startRun(solo.dataId, inSolo, { prompt: "x" }));
    expect(refused).toContain("pay_run_lines is outside");
    expect(allowed).not.toContain("is outside");
  });
});

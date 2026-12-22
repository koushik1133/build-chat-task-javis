import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * The ledger screens check the Books area. These are the other ways to reach the same figures: automations, scheduled
 * reports, the MCP server and agent tools.
 */

const m = vi.hoisted(() => ({
  requireScope: vi.fn(),
  query: vi.fn(),
  queryOne: vi.fn(),
  createAutomation: vi.fn(),
  getAutomation: vi.fn(),
  saveAutomation: vi.fn(),
  listRuns: vi.fn(),
  enqueueManualRun: vi.fn(),
  getSavedReport: vi.fn(),
  getSavedReportById: vi.fn(),
  getSchedule: vi.fn(),
  createSchedule: vi.fn(),
  updateSchedule: vi.fn(),
  runReport: vi.fn(),
  enqueue: vi.fn(),
  verifyApiKey: vi.fn(),
  buildHomeSummary: vi.fn(),
  effectivePermissions: vi.fn(),
}));

vi.mock("@/lib/auth/scope", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/scope")>("@/lib/auth/scope");
  return { ...actual, requireScope: m.requireScope, effectivePermissions: m.effectivePermissions };
});
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne, withRetry: (fn: () => unknown) => fn() }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));
vi.mock("@/lib/audit", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/request-limits", () => ({ rateLimitAsync: async () => ({ allowed: true }) }));
vi.mock("@/lib/plans/http", () => ({ planGate: async () => null }));
vi.mock("@/lib/automations/store", async () => {
  const actual = await vi.importActual<typeof import("@/lib/automations/store")>("@/lib/automations/store");
  return { ...actual, createAutomation: m.createAutomation, getAutomation: m.getAutomation, saveAutomation: m.saveAutomation, listRuns: m.listRuns };
});
vi.mock("@/lib/automations/triggers", () => ({ enqueueManualRun: m.enqueueManualRun, syntheticEvent: vi.fn() }));
vi.mock("@/lib/automations/engine", () => ({ runQueued: async () => undefined }));
vi.mock("@/lib/reports/store", async () => {
  const actual = await vi.importActual<typeof import("@/lib/reports/store")>("@/lib/reports/store");
  return { ...actual, getSavedReport: m.getSavedReport, getSavedReportById: m.getSavedReportById, getSchedule: m.getSchedule, createSchedule: m.createSchedule, updateSchedule: m.updateSchedule };
});
vi.mock("@/lib/reports/query", () => ({
  resolveDataset: async (_d: string, key: string) => ({ key, area: key === "journal_lines" || key === "account_balances" ? "books" : "billing" }),
  runReport: m.runReport,
}));
vi.mock("@/lib/org-settings", () => ({ getOrgSettings: async () => ({ timezone: "UTC" }) }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: m.enqueue }));
vi.mock("@/lib/api-keys", () => ({ verifyApiKey: m.verifyApiKey }));
vi.mock("@/lib/home/summary", () => ({ buildHomeSummary: m.buildHomeSummary }));
vi.mock("@/lib/agents/tools/index", () => ({ ensureToolsLoaded: () => undefined }));

import { registerTool, getTool } from "@/lib/agents/registry";

const scopeWith = (allowed: string[]) => ({
  dataId: "org-data",
  userId: "u1",
  email: "o@x.io",
  can: (a: string, edit?: boolean) => allowed.includes(a) || (!edit && allowed.includes(`${a}:view`)),
});
const staff = () => scopeWith(["agents", "reports"]);
const send = (method: string, body?: unknown) => new Request("http://x/api", { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });

const toolStep = (tool: string, input: Record<string, unknown> = {}) => ({ id: "s1", kind: "tool", config: { tool, input } });
const definition = (steps: unknown[]) => ({ name: "Weekly", trigger_type: "manual", steps });
const row = (steps: unknown[]) => ({ id: "a1", user_id: "org-data", name: "Weekly", description: null, trigger_type: "manual", trigger_config: "{}", conditions: null, steps: JSON.stringify(steps), autonomy: "auto", enabled: true, status: "active", version: 1 });
const run = { id: "r1", automation_id: "a1", status: "succeeded", context: JSON.stringify({ secret: "profit 9000" }), step_results: JSON.stringify([{ step_id: "s1", kind: "tool", status: "ok", summary: "Net profit 9000", output: { profit: 9000 }, ms: 1, at: "2026-12-22" }]), created_at: "2026-12-22" };

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.query.mockResolvedValue([]);
});

describe("automations that reach the ledger", () => {
  it("cannot be created by someone without Books and bank", async () => {
    const { POST } = await import("@/app/api/automations/route");
    for (const step of [toolStep("books.pnl"), toolStep("reports.run", { spec: { dataset: "journal_lines" } }), toolStep("reports.run", { spec: { dataset: "{{event.data.dataset}}" } })]) {
      m.requireScope.mockResolvedValueOnce(staff());
      expect((await POST(send("POST", definition([step])))).status).toBe(403);
    }
    expect(m.createAutomation).not.toHaveBeenCalled();
  });

  it("can still be created when they read ordinary figures, or by someone with Books", async () => {
    const { POST } = await import("@/app/api/automations/route");
    m.createAutomation.mockResolvedValue(row([]));
    m.requireScope.mockResolvedValueOnce(staff());
    expect((await POST(send("POST", definition([toolStep("reports.run", { spec: { dataset: "invoices" } })])))).status).toBe(201);
    m.requireScope.mockResolvedValueOnce(scopeWith(["agents", "books:view"]));
    expect((await POST(send("POST", definition([toolStep("books.pnl")])))).status).toBe(201);
    // Posting to the ledger needs edit access, not just view.
    m.requireScope.mockResolvedValueOnce(scopeWith(["agents", "books:view"]));
    expect((await POST(send("POST", definition([toolStep("books.post_journal")])))).status).toBe(403);
  });

  it("cannot be run or changed by them, but can be switched off", async () => {
    const [{ PATCH }, { POST: runNow }] = await Promise.all([import("@/app/api/automations/[id]/route"), import("@/app/api/automations/[id]/run/route")]);
    m.getAutomation.mockResolvedValue(row([toolStep("books.pnl")]));
    m.saveAutomation.mockResolvedValue(row([]));

    m.requireScope.mockResolvedValueOnce(staff());
    expect((await runNow(send("POST", {}), at("a1"))).status).toBe(403);
    expect(m.enqueueManualRun).not.toHaveBeenCalled();

    for (const patch of [{ enabled: true }, { name: "x" }, { steps: [] }]) {
      m.requireScope.mockResolvedValueOnce(staff());
      expect((await PATCH(send("PATCH", patch), at("a1"))).status).toBe(403);
    }
    expect(m.saveAutomation).not.toHaveBeenCalled();

    m.requireScope.mockResolvedValueOnce(staff());
    expect((await PATCH(send("PATCH", { status: "paused" }), at("a1"))).status).toBe(200);
  });

  it("does not show them what a ledger step returned", async () => {
    const { GET } = await import("@/app/api/automations/runs/route");
    m.getAutomation.mockResolvedValue(row([toolStep("books.pnl")]));
    m.listRuns.mockResolvedValue([run]);
    m.requireScope.mockResolvedValueOnce(staff());
    const hidden = await (await GET(send("GET"))).text();
    expect(hidden).not.toContain("9000");
    expect(hidden).toContain("succeeded");
    m.requireScope.mockResolvedValueOnce(scopeWith(["agents", "books"]));
    expect(await (await GET(send("GET"))).text()).toContain("Net profit 9000");
  });
});

describe("scheduled reports on ledger data", () => {
  const report = { id: "rep1", name: "Journal", spec: { dataset: "journal_lines" } };

  it("cannot be created or redirected by someone without Books and bank", async () => {
    const [{ POST }, { PATCH }] = await Promise.all([import("@/app/api/reports/schedules/route"), import("@/app/api/reports/schedules/[id]/route")]);
    m.getSavedReport.mockResolvedValue(report);
    m.getSchedule.mockResolvedValue({ id: "sch1", report_id: "rep1" });
    m.updateSchedule.mockResolvedValue({ id: "sch1", enabled: false, cadence: "weekly" });

    m.requireScope.mockResolvedValueOnce(staff());
    expect((await POST(send("POST", { report_id: "rep1", recipients: ["me@x.io"] }) as never)).status).toBe(403);
    m.requireScope.mockResolvedValueOnce(staff());
    expect((await PATCH(send("PATCH", { recipients: ["me@x.io"] }) as never, at("sch1"))).status).toBe(403);
    expect(m.createSchedule).not.toHaveBeenCalled();
    expect(m.updateSchedule).not.toHaveBeenCalled();

    m.requireScope.mockResolvedValueOnce(staff());
    expect((await PATCH(send("PATCH", { enabled: false }) as never, at("sch1"))).status).toBe(200);
  });

  it("stops being sent once the person who set it up may no longer see the figures", async () => {
    const { sendDueReportSchedules } = await import("@/lib/reports/digest");
    const schedule = { id: "sch1", user_id: "org-data", report_id: "rep1", cadence: "weekly", hour: 8, weekday: 1, day_of_month: null, recipients: JSON.stringify(["me@x.io"]), format: "inline", enabled: true, created_by: "staff-user", created_at: "2026-12-01", updated_at: "2026-12-01" };
    m.query.mockImplementation(async (sql: string) => (sql.startsWith("SELECT * FROM report_schedules") ? [schedule] : [{ id: "sch1" }]));
    m.queryOne.mockResolvedValue({ role: "manager", org_id: "o1" });
    m.effectivePermissions.mockResolvedValue({ books: { view: false, edit: false } });
    m.getSavedReportById.mockResolvedValue(report);

    const out = await sendDueReportSchedules(5);
    expect(out).toMatchObject({ sent: 0, skipped: 1 });
    expect(m.runReport).not.toHaveBeenCalled();
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(m.query.mock.calls.some((c) => String(c[0]).includes("SET enabled = FALSE"))).toBe(true);
  });
});

describe("tools keep the caller's access", () => {
  it("passes an API key's scopes to the tool, so a reports key cannot read the books", async () => {
    registerTool({
      name: "reports.probe",
      module: "reports",
      description: "test probe",
      input: z.object({}),
      parameters: { type: "object", properties: {} },
      scope: "read",
      preview: () => "probe",
      async run(ctx) {
        return { ok: true, summary: `books=${ctx.can?.("books") ?? "unset"} reports=${ctx.can?.("reports") ?? "unset"}` };
      },
    });
    m.verifyApiKey.mockResolvedValue({ userId: "org-data", keyId: "key-1234567", scopes: ["read:reports"] });
    const { POST } = await import("@/app/api/mcp/route");
    const req = new Request("http://x/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer k" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "reports.probe", arguments: {} } }),
    });
    const body = await (await POST(req as never)).text();
    expect(body).toContain("books=false reports=true");
  });

  it("builds the Home summary with the caller's access", async () => {
    await import("@/lib/agents/tools/home");
    m.buildHomeSummary.mockResolvedValue({ kpis: [], needsYou: [], empty: false });
    await getTool("home.summary")!.run({ userId: "org-data", runId: "r", agentId: null, autonomy: "approve", can: (a) => a === "tasks" }, {});
    const { can } = m.buildHomeSummary.mock.calls[0][0] as { can: (a: string) => boolean };
    expect([can("billing"), can("tasks")]).toEqual([false, true]);
  });
});

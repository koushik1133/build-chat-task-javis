import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * SEC: an API key holding only `write:agents` must not be able to approve
 * (and thereby execute) a queued tool call from an area its scopes exclude.
 */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
}));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/agents/tools/index", () => ({ ensureToolsLoaded: () => undefined }));
vi.mock("@/lib/agents/queue", () => ({ enqueueJob: vi.fn(async () => undefined) }));
vi.mock("@/lib/agents/memory", () => ({ rememberCorrection: vi.fn(async () => undefined) }));

const run = vi.hoisted(() => vi.fn<(ctx: { can?: (area: string, edit?: boolean) => boolean; everyArea?: boolean }) => Promise<{ ok: boolean; summary: string }>>(async () => ({ ok: true, summary: "refunded" })));
vi.mock("@/lib/agents/registry", async () => {
  const { z } = await import("zod");
  const spec = { name: "billing.refund", description: "Refund", module: "billing", scope: "write", input: z.object({ id: z.string() }).strict(), parameters: {}, run };
  const apply = { ...spec, name: "snapshots.apply", description: "Apply", module: "snapshots" };
  const AREA: Record<string, string> = { billing: "billing", snapshots: "settings" };
  const gateArea = (s: { module: string }) => AREA[s.module];
  return {
    getTool: (name: string) => [spec, apply].find((t) => t.name === name),
    gateArea,
    mayUseTool: (s: { module: string; scope: string }, can?: (area: string, edit?: boolean) => boolean) => !can || can(gateArea(s), s.scope === "write"),
  };
});

import { ApprovalError, assertScopesMayExecute, decideApproval } from "@/lib/approvals/decide";
import { DEFAULT_MATRIX, type Area, type Role } from "@/lib/auth/roles";

const pending = { id: "ap1", run_id: "mcp", agent_id: null, tool_name: "billing.refund", input: '{"id":"inv1"}', preview: "Refund inv1", status: "pending", decided_by: null, decided_at: null, expires_at: null, created_at: "2026-01-01T00:00:00Z" };

describe("approval decisions respect the caller's API-key scopes", () => {
  beforeEach(() => {
    db.query.mockReset();
    db.queryOne.mockReset();
    run.mockClear();
  });

  it("assertScopesMayExecute: write:agents alone cannot execute a billing write", () => {
    expect(() => assertScopesMayExecute("billing.refund", ["write:agents"])).toThrow(ApprovalError);
    try {
      assertScopesMayExecute("billing.refund", ["write:agents"]);
    } catch (err) {
      expect((err as ApprovalError).status).toBe(403);
      expect((err as ApprovalError).message).toContain("write:billing");
    }
    expect(() => assertScopesMayExecute("billing.refund", ["write:billing"])).not.toThrow();
    expect(() => assertScopesMayExecute("billing.refund", ["mcp"])).not.toThrow();
    expect(() => assertScopesMayExecute("billing.refund", undefined)).not.toThrow();
    // Unknown tools are left to the executor (it reports "not registered").
    expect(() => assertScopesMayExecute("nope.tool", ["read:crm"])).not.toThrow();
  });

  it("refuses to approve out-of-scope tools before touching the approval row", async () => {
    db.queryOne.mockResolvedValueOnce(pending); // getApproval
    await expect(decideApproval("org1", "ap1", { decision: "approved" }, "api_key:k1", { allowedScopes: ["write:agents"] })).rejects.toMatchObject({ status: 403 });
    const updates = db.queryOne.mock.calls.filter(([sql]) => /UPDATE approvals/.test(sql));
    expect(updates).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it("approves and executes when the key holds the tool's scope", async () => {
    db.queryOne.mockResolvedValueOnce(pending); // getApproval
    db.queryOne.mockResolvedValueOnce({ ...pending, status: "approved" }); // UPDATE … RETURNING
    db.queryOne.mockResolvedValueOnce({ ...pending, status: "approved", preview: "Refund inv1 — Done: refunded" }); // preview update
    const out = await decideApproval("org1", "ap1", { decision: "approved" }, "api_key:k1", { allowedScopes: ["write:billing", "write:agents"] });
    expect(run).toHaveBeenCalledTimes(1);
    expect(out.outcome).toBe("Done: refunded");
    const update = db.queryOne.mock.calls.find(([sql]) => /UPDATE approvals SET status/.test(sql));
    expect(update?.[1]).toEqual(["approved", "api_key:k1", "ap1", null, "org1"]);
  });

  it("rejecting never needs the tool's scope", async () => {
    db.queryOne.mockResolvedValueOnce({ ...pending, status: "rejected" }); // UPDATE … RETURNING
    const out = await decideApproval("org1", "ap1", { decision: "rejected" }, "api_key:k1", { allowedScopes: ["write:agents"] });
    expect(out.approval.status).toBe("rejected");
    expect(run).not.toHaveBeenCalled();
  });

  const as = (role: Role) => (area: Area, edit = false) => DEFAULT_MATRIX[role][area][edit ? "edit" : "view"];
  const snapshot = { ...pending, tool_name: "snapshots.apply", preview: "Apply snapshot" };

  it("a manager without access to Settings cannot approve a settings tool, but can reject it", async () => {
    db.queryOne.mockResolvedValueOnce(snapshot); // getApproval
    await expect(decideApproval("org1", "ap1", { decision: "approved" }, "manager1", { can: as("manager") })).rejects.toMatchObject({ status: 403, message: expect.stringContaining("Settings") });
    expect(db.queryOne.mock.calls.filter(([sql]) => /UPDATE approvals/.test(sql))).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();

    db.queryOne.mockResolvedValueOnce({ ...snapshot, status: "rejected" });
    expect((await decideApproval("org1", "ap1", { decision: "rejected" }, "manager1", { can: as("manager") })).approval.status).toBe("rejected");
  });

  it("an admin approves it, and the tool runs with the admin's own access", async () => {
    db.queryOne.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({ ...snapshot, status: "approved" });
    const can = as("admin");
    expect((await decideApproval("org1", "ap1", { decision: "approved" }, "admin1", { can })).outcome).toBe("Done: refunded");
    expect(run.mock.calls[0][0]).toMatchObject({ can, everyArea: true });
  });

  it("a tool approved by an API key touches only what the key's scopes allow", async () => {
    db.queryOne.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({ ...snapshot, status: "approved" });
    await decideApproval("org1", "ap1", { decision: "approved" }, "api_key:k1", { allowedScopes: ["write:agents", "write:settings"] });
    const can = run.mock.calls[0][0].can!;
    expect(can("settings", true)).toBe(true);
    expect(can("billing", true)).toBe(false);
    expect(can("billing")).toBe(false);
  });

  it("in-app operators (no scopes passed) keep the existing behaviour", async () => {
    db.queryOne.mockResolvedValueOnce({ ...pending, status: "approved" });
    db.queryOne.mockResolvedValueOnce({ ...pending, status: "approved" });
    const out = await decideApproval("org1", "ap1", { decision: "approved" });
    expect(out.approval.status).toBe("approved");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

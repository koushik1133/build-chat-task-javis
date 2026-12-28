import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/** A workspace in memory: the lookups the authority rules make, answered by table. */
const db = vi.hoisted(() => ({
  members: [] as Array<{ userId: string; role: string; status: string }>,
  overrides: [] as Array<{ role: string; area: string; can_view: boolean; can_edit: boolean }>,
  keys: new Map<string, string>(),
  hasOrg: true,
}));

vi.mock("@/lib/dsql", () => ({
  query: vi.fn(async (sql: string, p: unknown[] = []) => {
    if (sql.includes("JOIN organizations")) return db.members.filter((m) => m.userId === p[1]).map((m) => ({ org_id: "org", role: m.role, status: m.status }));
    if (sql.includes("SELECT DISTINCT role FROM memberships")) return [...new Set(db.members.map((m) => m.role).filter((r) => r !== "owner" && r !== "admin"))].map((role) => ({ role }));
    if (sql.includes("role_area_overrides")) return db.overrides.filter((o) => o.role === p[1]);
    return [];
  }),
  queryOne: vi.fn(async (sql: string, p: unknown[] = []) => {
    if (sql.includes("FROM organizations")) return db.hasOrg ? { id: "org" } : null;
    if (sql.includes("FROM api_keys")) return db.keys.has(String(p[0])) ? { scopes: db.keys.get(String(p[0])) } : null;
    return null;
  }),
  withRetry: async <T,>(fn: () => Promise<T>) => fn(),
}));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined), EVENT_TYPES: [] }));
vi.mock("@/lib/agents/tools/index", () => ({ ensureToolsLoaded: () => undefined }));

import { authorsOf, canForAuthors, LEGACY_AUTHOR, SYSTEM_AUTHOR } from "@/lib/agents/authority";
import { getTool, registerTool } from "@/lib/agents/registry";
import { executeRun } from "@/lib/automations/engine";
import { defaultDeps, type StepDeps } from "@/lib/automations/actions";
import type { AutomationRow, RunRow } from "@/lib/automations/store";

const ran: string[] = [];
// Members may view billing but not change it, and may not see the books or the team screens at all.
for (const [name, module, scope] of [["billing.probe_write", "billing", "write"], ["books.probe_read", "books", "read"], ["workforce.probe_read", "workforce", "read"]] as const) {
  registerTool({
    name,
    module,
    description: "probe",
    input: z.object({}),
    parameters: { type: "object", properties: {} },
    scope,
    run: async () => {
      ran.push(name);
      return { ok: true, summary: "figures" };
    },
  });
}

beforeEach(() => {
  ran.length = 0;
  db.hasOrg = true;
  db.keys.clear();
  db.overrides = [{ role: "member", area: "agents", can_view: true, can_edit: true }];
  db.members = [
    { userId: "owner", role: "owner", status: "active" },
    { userId: "boss", role: "admin", status: "active" },
    { userId: "mgr", role: "manager", status: "active" },
    { userId: "mem", role: "member", status: "active" },
    { userId: "gone", role: "admin", status: "removed" },
  ];
});

const allows = async (authors: string[], area: "books" | "billing" | "settings" | "team", edit = false) => {
  const can = await canForAuthors("owner", authors);
  return can ? can(area, edit) : true;
};

describe("who a run answers to", () => {
  it("the last editor, else the creator, else nobody on record", () => {
    expect(authorsOf({ created_by: "a", edited_by: "b" })).toEqual(["b"]);
    expect(authorsOf({ created_by: "a", edited_by: null })).toEqual(["a"]);
    expect(authorsOf({})).toEqual([LEGACY_AUTHOR]);
  });

  it("owner, admin and code-written work is not restricted", async () => {
    for (const a of ["owner", "boss", SYSTEM_AUTHOR]) expect(await canForAuthors("owner", [a])).toBeUndefined();
  });

  it("a member gets what a member may do now; several authors get only what all of them may", async () => {
    expect(await allows(["mem"], "books")).toBe(false);
    expect(await allows(["mgr"], "books", true)).toBe(true);
    expect(await allows(["mgr", "mem"], "books")).toBe(false);
    expect(await allows(["owner", "mem"], "books")).toBe(false);
  });

  it("someone removed, or never a member, has nothing", async () => {
    expect(await allows(["gone"], "billing")).toBe(false);
    expect(await allows(["stranger"], "billing")).toBe(false);
  });

  it("never widens the run's own permissions", async () => {
    const can = await canForAuthors("owner", ["owner"], (a) => a !== "books");
    expect(can?.("books")).toBe(false);
    const both = await canForAuthors("owner", ["mgr"], (a) => a !== "billing");
    expect(both?.("billing")).toBe(false);
  });

  it("an API key is held to its current scopes, and a revoked one to nothing", async () => {
    db.keys.set("k1", JSON.stringify(["read:billing"]));
    expect(await allows(["api_key:k1"], "billing")).toBe(true);
    expect(await allows(["api_key:k1"], "books")).toBe(false);
    expect(await allows(["api_key:revoked"], "billing")).toBe(false);
  });

  it("rows with no author: the owner's access only where nobody else has ever been in the workspace", async () => {
    // Managers may edit agents by default, so an old row is held to a manager: books yes, payroll no.
    db.overrides = [];
    db.members = db.members.filter((m) => m.userId !== "mem" && m.userId !== "gone");
    expect(await allows([LEGACY_AUTHOR], "books")).toBe(true);
    expect(await allows([LEGACY_AUTHOR], "settings")).toBe(false);
    // A member who can edit agents could have made it too.
    db.overrides = [{ role: "member", area: "agents", can_view: true, can_edit: true }];
    db.members.push({ userId: "mem", role: "member", status: "active" });
    expect(await allows([LEGACY_AUTHOR], "books")).toBe(false);
    db.members = db.members.filter((m) => m.role === "owner" || m.role === "admin");
    expect(await canForAuthors("owner", [LEGACY_AUTHOR])).toBeUndefined();
    db.hasOrg = false;
    expect(await canForAuthors("owner", [LEGACY_AUTHOR])).toBeUndefined();
  });
});

describe("automation tool steps", () => {
  const deps: StepDeps = { ...defaultDeps, getTool, needsApproval: () => false };

  async function attempt(tool: string, authored: Partial<AutomationRow>, actingFor: string | null = null) {
    const context = { event: { id: "e", type: "t", entity: "x", entity_id: "1", data: {}, created_at: "" }, entity: null, org: { id: "owner" }, automation: { id: "a1", name: "A" }, steps: {}, now: "" };
    const automation = {
      id: "a1", user_id: "owner", name: "A", trigger_type: "manual", trigger_config: "{}", conditions: null, autonomy: "auto", enabled: true, status: "active",
      steps: JSON.stringify([{ id: "s", kind: "tool", config: { tool, input: {} } }]), ...authored,
    } as unknown as AutomationRow;
    const run = { id: "r", user_id: "owner", automation_id: "a1", context: JSON.stringify(context), step_results: "[]", step_index: 0, acting_for: actingFor } as unknown as RunRow;
    return executeRun(run, automation, deps);
  }

  it("runs with the access of whoever wrote it, not the owner's", async () => {
    expect(await attempt("books.probe_read", { created_by: "mem" })).toBe("failed");
    expect(await attempt("billing.probe_write", { created_by: "owner", edited_by: "mem" })).toBe("failed");
    expect(await attempt("workforce.probe_read", { created_by: "gone" })).toBe("failed");
    expect(ran).toEqual([]);
    expect(await attempt("books.probe_read", { created_by: "mem", edited_by: "owner" })).toBe("done");
    expect(await attempt("billing.probe_write", { created_by: "mgr" })).toBe("done");
    expect(ran).toEqual(["books.probe_read", "billing.probe_write"]);
  });

  it("also answers to whoever started the run", async () => {
    expect(await attempt("books.probe_read", { created_by: "owner" }, "mem")).toBe("failed");
    expect(ran).toEqual([]);
  });
});

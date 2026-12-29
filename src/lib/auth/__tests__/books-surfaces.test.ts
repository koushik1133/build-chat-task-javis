import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));

import "@/lib/agents/tools/index";
import { getTool, listTools, registerTool } from "@/lib/agents/registry";
import { areaForTool } from "@/lib/agents/tool-scopes";
import { ApprovalError, assertApproverMayExecute } from "@/lib/approvals/decide";
import { STATIC_DATASETS } from "@/lib/reports/datasets";
import { ROUTES } from "@/lib/public-api/registry";
import { areaForHref } from "@/lib/search/pages";
import { NAV_AREA_BY_HREF } from "@/lib/app-nav";

/**
 * Books and bank is the most sensitive area. These tests walk every other door to the same figures (report datasets,
 * agent tools, approvals, the public API, payroll export) and check each one asks for the books permission.
 */

describe("report datasets that hold ledger figures", () => {
  it("journal lines and account balances need books, not just reports", () => {
    expect(STATIC_DATASETS.journal_lines.area).toBe("books");
    expect(STATIC_DATASETS.account_balances.area).toBe("books");
  });

  it("no dataset that reads a ledger or bank table is open to a lower area", () => {
    for (const ds of Object.values(STATIC_DATASETS)) {
      if (/journal_|ledger_accounts|bank_(lines|statements|feed)/.test(ds.from)) expect(ds.area, ds.key).toBe("books");
    }
  });
});

describe("agent tools", () => {
  it("every books.* tool belongs to the books module, which maps to the books area", () => {
    const booksTools = listTools().filter((t) => t.name.startsWith("books."));
    expect(booksTools.length).toBeGreaterThanOrEqual(6);
    for (const t of booksTools) {
      expect(t.module, t.name).toBe("books");
      expect(areaForTool(t), t.name).toBe("books");
    }
  });

  it("a books tool refuses a caller whose role cannot open Books, and does not run", async () => {
    const run = vi.fn(async () => ({ ok: true, summary: "ok" }));
    registerTool({ name: "books.guard_probe", module: "books", description: "probe", input: z.object({}), parameters: { type: "object", properties: {} }, scope: "read", run });
    const spec = getTool("books.guard_probe")!;
    const base = { userId: "d", runId: "r", agentId: null, autonomy: "auto" as const };

    const denied = await spec.run({ ...base, can: (a) => a !== "books" }, {});
    expect(denied.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();

    // View is not enough for a write tool.
    registerTool({ name: "books.guard_probe_w", module: "books", description: "probe", input: z.object({}), parameters: { type: "object", properties: {} }, scope: "write", run });
    const w = getTool("books.guard_probe_w")!;
    const viewOnly = await w.run({ ...base, can: (a, edit) => a === "books" && !edit }, {});
    expect(viewOnly.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();

    // The owner matrix (no `can`, e.g. cron) and a person with access both run.
    expect((await spec.run(base, {})).ok).toBe(true);
    expect((await spec.run({ ...base, can: () => true }, {})).ok).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("tools outside the books module are not changed by the guard", async () => {
    const run = vi.fn(async () => ({ ok: true, summary: "ok" }));
    registerTool({ name: "crm.guard_probe", module: "crm", description: "probe", input: z.object({}), parameters: { type: "object", properties: {} }, scope: "read", run });
    const r = await getTool("crm.guard_probe")!.run({ userId: "d", runId: "r", agentId: null, autonomy: "auto", can: () => false }, {});
    expect(r.ok).toBe(true);
  });
});

describe("approving a queued books tool", () => {
  beforeEach(() => undefined);

  it("needs books edit for a write tool and books view for a read tool", () => {
    const deny = (a: string) => a !== "books";
    expect(() => assertApproverMayExecute("books.post_journal", deny)).toThrow(ApprovalError);
    expect(() => assertApproverMayExecute("books.post_journal", (a, e) => a === "books" && !e)).toThrow(ApprovalError);
    expect(() => assertApproverMayExecute("books.pnl", deny)).toThrow(ApprovalError);
    expect(() => assertApproverMayExecute("books.post_journal", () => true)).not.toThrow();
  });

  it("asks for the tool's own area too, and leaves callers without a check alone", () => {
    expect(() => assertApproverMayExecute("crm.create_contact", () => false)).toThrow(/access to Customers/);
    expect(() => assertApproverMayExecute("crm.create_contact", (a) => a === "crm")).not.toThrow();
    // The area is the one the tool's screen asks for: team chat goes with Messages, not Settings.
    expect(() => assertApproverMayExecute("chat.send", (a) => a === "messaging")).not.toThrow();
    expect(() => assertApproverMayExecute("books.post_journal", undefined)).not.toThrow();
  });

  it("the in-app approval route passes the approver's own permissions", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/approvals/[id]/route.ts"), "utf8");
    expect(src).toMatch(/decideApproval\([^)]*\{ can: scope\.can \}\)/);
  });
});

describe("finding and listing the Books screen", () => {
  it("search and the menu treat /books as the books area, so staff without it never see the link", () => {
    expect(areaForHref("/books")).toBe("books");
    expect(areaForHref("/books?tab=bank")).toBe("books");
    expect(NAV_AREA_BY_HREF["/books"]).toBe("books");
  });
});

describe("public API", () => {
  it("every Books route and every ledger or bank-feed path needs a books key scope", () => {
    const defs = Object.values(ROUTES) as Array<{ id: string; path: string; tag?: string; scope: string }>;
    const booksy = defs.filter((d) => d.tag === "Books" || /^\/(ledger|bank-feeds)(\/|$)/.test(d.path));
    expect(booksy.length).toBeGreaterThanOrEqual(7);
    for (const d of booksy) expect(d.scope, d.id).toBe("read:books");
  });
});

describe("every route that reads the ledger or bank feeds", () => {
  const root = join(process.cwd(), "src/app/api");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "__tests__") continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "route.ts") files.push(p);
    }
  };
  walk(root);

  it("outside /api/v1 (key scopes, checked above) asks for the books area", () => {
    const reading = files.filter((f) => !f.includes("/api/v1/") && /from "@\/lib\/(ledger|bankfeeds)\/(?!http|types)/.test(readFileSync(f, "utf8")));
    expect(reading.length).toBeGreaterThanOrEqual(25);
    for (const f of reading) {
      const calls = readFileSync(f, "utf8").match(/requireScope\(\{[^}]*\}\)/g) ?? [];
      expect(calls.length, f).toBeGreaterThan(0);
      for (const c of calls) expect(c, f).toMatch(/area: "books"/);
    }
  });

  it("the v1 ledger and bank-feed routes go through the registry definitions that need read:books", () => {
    const v1 = files.filter((f) => f.includes("/api/v1/") && /@\/lib\/(ledger|bankfeeds)\//.test(readFileSync(f, "utf8")));
    expect(v1.length).toBeGreaterThanOrEqual(7);
    for (const f of v1) expect(readFileSync(f, "utf8"), f).toMatch(/op\(ROUTES\./);
  });
});

describe("payroll export", () => {
  it("is refused to someone without books, whatever their team access", async () => {
    vi.resetModules();
    vi.doMock("@/lib/workforce/http", () => ({
      workforceScope: async () => ({ ok: true, scope: { dataId: "d", can: (a: string) => a !== "books" } }),
      workforceError: () => new Response("err", { status: 500 }),
    }));
    const exp = vi.fn(async () => ({ lines: [], totals: {} }));
    vi.doMock("@/lib/workforce/payroll", () => ({ payrollExport: exp, payrollCsv: () => "" }));
    vi.doMock("@/lib/audit", () => ({ recordAudit: vi.fn() }));
    const { GET } = await import("@/app/api/workforce/payroll/route");
    const res = await GET(new (await import("next/server")).NextRequest("http://x/api/workforce/payroll?from=2026-01-01&to=2026-01-31"));
    expect(res.status).toBe(403);
    expect(exp).not.toHaveBeenCalled();
    vi.doUnmock("@/lib/workforce/http");
    vi.doUnmock("@/lib/workforce/payroll");
  });
});

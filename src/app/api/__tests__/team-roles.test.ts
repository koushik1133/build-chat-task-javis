import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireScope: vi.fn(),
  query: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/lib/auth/scope", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/scope")>("@/lib/auth/scope");
  return { ...actual, requireScope: m.requireScope };
});
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAudit: m.recordAudit }));
vi.mock("@/lib/request-limits", () => ({ rateLimitAsync: async () => ({ allowed: true }) }));

import { GET, PUT } from "@/app/api/team/roles/route";
import { ScopeError } from "@/lib/auth/scope";

const scope = (role: "owner" | "admin" | "member") => ({ orgId: "org-1", dataId: "data-1", userId: "u1", email: "o@x.io", role, isOwner: role === "owner" });
const put = (body: unknown) => new Request("http://x/api/team/roles", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  m.requireScope.mockReset();
  m.query.mockReset().mockResolvedValue([]);
  m.recordAudit.mockReset();
});

describe("GET /api/team/roles", () => {
  it("needs the signed-in user to see the team", async () => {
    m.requireScope.mockRejectedValueOnce(new ScopeError("FORBIDDEN", "no"));
    expect((await GET()).status).toBe(403);
    m.requireScope.mockRejectedValueOnce(new ScopeError("UNAUTHORIZED"));
    expect((await GET()).status).toBe(401);
    expect(m.requireScope).toHaveBeenCalledWith({ area: "team" });
  });

  it("returns what each adjustable role can do and whether the caller may change it", async () => {
    m.requireScope.mockResolvedValueOnce(scope("admin"));
    const res = await GET();
    const body = await res.json();
    expect(body.roles).toEqual(["manager", "member", "viewer"]);
    expect(body.canAdjust).toBe(false);
    expect(body.effective.member.books).toEqual({ view: false, edit: false });
    expect(body.areas).toContain("books");
    expect(body.areas).not.toContain("settings");
  });
});

describe("PUT /api/team/roles", () => {
  it("only the owner may change role access", async () => {
    m.requireScope.mockResolvedValueOnce(scope("admin"));
    const res = await PUT(put({ role: "member", area: "books", level: "view" }));
    expect(res.status).toBe(403);
    expect(m.query).not.toHaveBeenCalled();
    expect(m.recordAudit).not.toHaveBeenCalled();
  });

  it("the owner grants books to staff, and it is written to the audit log", async () => {
    m.requireScope.mockResolvedValueOnce(scope("owner"));
    const res = await PUT(put({ role: "member", area: "books", level: "view" }));
    expect(res.status).toBe(200);
    const insert = m.query.mock.calls.find((c) => /INSERT INTO role_area_overrides/.test(c[0]));
    expect(insert?.[1]).toEqual(["org-1", "member", "books", true, false]);
    expect(m.recordAudit).toHaveBeenCalledTimes(1);
    expect(m.recordAudit.mock.calls[0][1]).toMatchObject({ action: "update", entity: "member_role", entityId: "member:books", before: { "member access to books": "none" }, after: { "member access to books": "view" } });
  });

  it("does not log a change that changed nothing", async () => {
    m.requireScope.mockResolvedValueOnce(scope("owner"));
    await PUT(put({ role: "member", area: "books", level: "none" }));
    expect(m.recordAudit).not.toHaveBeenCalled();
  });

  it("refuses to change owner or admin, admin-only areas or edit for a viewer", async () => {
    for (const body of [{ role: "admin", area: "books", level: "none" }, { role: "owner", area: "books", level: "none" }, { role: "member", area: "settings", level: "edit" }, { role: "viewer", area: "books", level: "edit" }]) {
      m.requireScope.mockResolvedValueOnce(scope("owner"));
      const res = await PUT(put(body));
      expect([400, 403], JSON.stringify(body)).toContain(res.status);
    }
    expect(m.query.mock.calls.filter((c) => /INSERT INTO role_area_overrides/.test(c[0]))).toHaveLength(0);
  });

  it("rejects malformed bodies", async () => {
    m.requireScope.mockResolvedValueOnce(scope("owner"));
    expect((await PUT(put({ role: "member", area: "books", level: "godmode" }))).status).toBe(400);
    m.requireScope.mockResolvedValueOnce(scope("owner"));
    expect((await PUT(put({ role: "member", area: "books", level: "view", extra: 1 }))).status).toBe(400);
  });

  it("reset puts a role back to the defaults and logs it", async () => {
    m.requireScope.mockResolvedValueOnce(scope("owner"));
    m.query.mockResolvedValueOnce([{ area: "books" }]); // the changed areas
    const res = await PUT(put({ role: "member", reset: true }));
    expect(res.status).toBe(200);
    expect(m.recordAudit.mock.calls[0][1]).toMatchObject({ entity: "member_role", entityId: "member:*" });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const q = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: q.query }));

import { loadRoleMatrix, resetRole, RolePermissionError, setRoleAreaLevel } from "../role-permissions";
import { levelOf } from "../roles";

beforeEach(() => q.query.mockReset());

describe("role permissions store", () => {
  it("loads defaults plus this workspace's changes for the adjustable roles only", async () => {
    q.query.mockResolvedValueOnce([{ role: "member", area: "books", can_view: true, can_edit: false }]);
    const m = await loadRoleMatrix("org-1");
    expect(Object.keys(m.effective)).toEqual(["manager", "member", "viewer"]);
    expect(levelOf(m.effective.member.books)).toBe("view");
    expect(levelOf(m.defaults.member.books)).toBe("none");
    expect(levelOf(m.effective.viewer.books)).toBe("none");
  });

  it("granting writes one override row scoped to the workspace", async () => {
    q.query.mockResolvedValueOnce([]); // load
    q.query.mockResolvedValueOnce([]); // upsert
    const change = await setRoleAreaLevel("org-1", "member", "books", "view");
    expect(change).toEqual({ role: "member", area: "books", before: "none", after: "view" });
    const [sql, params] = q.query.mock.calls[1];
    expect(sql).toMatch(/INSERT INTO role_area_overrides/);
    expect(params).toEqual(["org-1", "member", "books", true, false]);
  });

  it("setting a role back to its default deletes the override", async () => {
    q.query.mockResolvedValueOnce([{ role: "member", area: "books", can_view: true, can_edit: false }]);
    q.query.mockResolvedValueOnce([]);
    const change = await setRoleAreaLevel("org-1", "member", "books", "none");
    expect(change.before).toBe("view");
    expect(q.query.mock.calls[1][0]).toMatch(/DELETE FROM role_area_overrides/);
  });

  it("refuses owner and admin rows, admin-only areas, unknown areas and edit for viewers", async () => {
    await expect(setRoleAreaLevel("org-1", "owner", "books", "none")).rejects.toMatchObject({ status: 403 });
    await expect(setRoleAreaLevel("org-1", "admin", "books", "none")).rejects.toMatchObject({ status: 403 });
    await expect(setRoleAreaLevel("org-1", "member", "settings", "edit")).rejects.toMatchObject({ status: 403 });
    await expect(setRoleAreaLevel("org-1", "member", "team", "edit")).rejects.toBeInstanceOf(RolePermissionError);
    await expect(setRoleAreaLevel("org-1", "member", "nonsense", "view")).rejects.toMatchObject({ status: 403 });
    q.query.mockResolvedValue([]);
    await expect(setRoleAreaLevel("org-1", "viewer", "books", "edit")).rejects.toMatchObject({ status: 400 });
    expect(q.query).not.toHaveBeenCalled();
  });

  it("reset removes every change for the role and says which areas were changed", async () => {
    q.query.mockResolvedValueOnce([{ area: "books" }, { area: "pos" }, { area: "bogus" }]);
    q.query.mockResolvedValueOnce([]);
    expect(await resetRole("org-1", "member")).toEqual(["books", "pos"]);
    expect(q.query.mock.calls[1][0]).toMatch(/DELETE FROM role_area_overrides WHERE org_id = \$1 AND role = \$2/);
    await expect(resetRole("org-1", "owner")).rejects.toMatchObject({ status: 403 });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The real requireScope with a staff member in someone else's workspace: Books and bank are off by default and come on
 * only when the owner's stored override (what Settings > Team writes) says so.
 */
const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), query: vi.fn(), queryOne: vi.fn(), cookieGet: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ requireUser: mocks.requireUser, createClient: vi.fn(), createAdminClient: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: mocks.query, queryOne: mocks.queryOne }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: mocks.cookieGet }) }));

import { requireScope } from "@/lib/auth/scope";

const USER = { id: "staff1", email: "cashier@x.com" };
const PERSONAL = { id: "org-p", name: "p", slug: "p", owner_user_id: "staff1", settings: null };
const SHOP = { id: "org-shop", name: "Shop", slug: "shop", owner_user_id: "owner1", settings: null };

function asStaff(role: "member" | "viewer" | "manager", overrides: Array<{ area: string; can_view: boolean | null; can_edit: boolean | null }> = []) {
  mocks.requireUser.mockResolvedValue({ user: USER });
  mocks.cookieGet.mockReturnValue({ value: "org-shop" });
  mocks.queryOne.mockReset().mockResolvedValueOnce(PERSONAL).mockResolvedValueOnce({ ...SHOP, role });
  mocks.query.mockImplementation(async (sql: string) => (String(sql).includes("role_area_overrides") ? overrides : []));
}

beforeEach(() => {
  mocks.requireUser.mockReset();
  mocks.query.mockReset();
  mocks.cookieGet.mockReset();
});

describe("books and bank for staff", () => {
  it("a staff member and a viewer cannot open books, bank lines or the ledger by default", async () => {
    for (const role of ["member", "viewer"] as const) {
      asStaff(role);
      await expect(requireScope({ area: "books" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("they still do their everyday work", async () => {
    asStaff("member");
    const s = await requireScope({ area: "pos", edit: true });
    expect(s.can("billing")).toBe(true);
    expect(s.can("books")).toBe(false);
  });

  it("a manager keeps access, as before", async () => {
    asStaff("manager");
    const s = await requireScope({ area: "books", edit: true });
    expect(s.role).toBe("manager");
  });

  it("the owner can grant view only, then view and change", async () => {
    asStaff("member", [{ area: "books", can_view: true, can_edit: false }]);
    const viewOnly = await requireScope({ area: "books" });
    expect(viewOnly.can("books")).toBe(true);
    expect(viewOnly.can("books", true)).toBe(false);
    asStaff("member", [{ area: "books", can_view: true, can_edit: false }]);
    await expect(requireScope({ area: "books", edit: true })).rejects.toMatchObject({ code: "FORBIDDEN" });

    asStaff("member", [{ area: "books", can_view: true, can_edit: true }]);
    expect((await requireScope({ area: "books", edit: true })).can("books", true)).toBe(true);
  });

  it("the owner can also take everyday access away", async () => {
    asStaff("member", [{ area: "pos", can_view: false, can_edit: false }]);
    await expect(requireScope({ area: "pos" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a stored viewer edit or a stored team grant is ignored when read", async () => {
    asStaff("viewer", [{ area: "billing", can_view: true, can_edit: true }, { area: "books", can_view: true, can_edit: true }]);
    const s = await requireScope({ area: "billing" });
    expect(s.can("billing", true)).toBe(false);
    expect(s.can("books")).toBe(false);
    asStaff("member", [{ area: "team", can_view: true, can_edit: true }, { area: "settings", can_view: true, can_edit: true }]);
    const m = await requireScope({ area: "pos" });
    expect(m.can("team")).toBe(false);
    expect(m.can("settings")).toBe(false);
  });

  it("owners and admins keep everything whatever is stored", async () => {
    asStaff("admin" as never, AREAS_OFF());
    const a = await requireScope({ area: "books", edit: true });
    expect(a.can("team", true)).toBe(true);
  });

  it("when the owner's changes cannot be read, Books and bank stays closed to staff and managers", async () => {
    for (const role of ["member", "manager", "viewer"] as const) {
      mocks.requireUser.mockResolvedValue({ user: USER });
      mocks.cookieGet.mockReturnValue({ value: "org-shop" });
      mocks.queryOne.mockReset().mockResolvedValueOnce(PERSONAL).mockResolvedValueOnce({ ...SHOP, role });
      mocks.query.mockImplementation(async (sql: string) => {
        if (String(sql).includes("role_area_overrides")) throw new Error("connection reset");
        return [];
      });
      const s = await requireScope({ area: "pos" });
      expect(s.can("books"), role).toBe(false);
      expect(s.can("crm"), role).toBe(true); // everyday access falls back to the standard rows
    }
  });
});

function AREAS_OFF() {
  return ["books", "team", "settings", "billing"].map((area) => ({ area, can_view: false, can_edit: false }));
}

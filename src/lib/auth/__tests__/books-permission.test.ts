import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ADJUSTABLE_ROLES, AREAS, DEFAULT_MATRIX, ROLES, adjustableAreas, allowedLevels, applyOverrides, levelOf, permissionOf } from "@/lib/auth/roles";

describe("books and bank permission area", () => {
  it("exists, and owners, admins and managers keep it", () => {
    expect(AREAS).toContain("books");
    expect(DEFAULT_MATRIX.owner.books).toEqual({ view: true, edit: true });
    expect(DEFAULT_MATRIX.admin.books).toEqual({ view: true, edit: true });
    expect(DEFAULT_MATRIX.manager.books).toEqual({ view: true, edit: true });
  });

  it("staff members and viewers get nothing until the owner grants it", () => {
    expect(DEFAULT_MATRIX.member.books).toEqual({ view: false, edit: false });
    expect(DEFAULT_MATRIX.viewer.books).toEqual({ view: false, edit: false });
    // They can still reach what staff need day to day.
    expect(DEFAULT_MATRIX.member.pos.edit).toBe(true);
    expect(DEFAULT_MATRIX.member.billing.view).toBe(true);
  });

  it("every role has a cell for every area, and edit never exists without view", () => {
    for (const r of ROLES) for (const a of AREAS) {
      const c = DEFAULT_MATRIX[r][a];
      expect(c, `${r}.${a}`).toBeDefined();
      if (c.edit) expect(c.view).toBe(true);
    }
  });

  /** Every ledger and bank route must ask for the books area, never the wider billing area. */
  it("every /api/ledger route is gated on books", () => {
    const root = join(process.cwd(), "src/app/api/ledger");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name === "route.ts") files.push(p);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThanOrEqual(25);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const calls = src.match(/requireScope\(\{[^}]*\}\)/g) ?? [];
      expect(calls.length, `${f} must check the signed-in user`).toBeGreaterThan(0);
      for (const c of calls) expect(c, `${f}: ${c}`).toMatch(/area: "books"/);
    }
  });
});

describe("role access the owner can adjust", () => {
  it("only roles below admin and areas other than team and settings can be changed", () => {
    expect([...ADJUSTABLE_ROLES]).toEqual(["manager", "member", "viewer"]);
    expect(adjustableAreas()).not.toContain("team");
    expect(adjustableAreas()).not.toContain("settings");
    expect(adjustableAreas()).toContain("books");
  });

  it("a viewer can never be given edit; admin-only areas have one fixed level", () => {
    expect(allowedLevels("viewer", "books")).toEqual(["none", "view"]);
    expect(allowedLevels("member", "books")).toEqual(["none", "view", "edit"]);
    expect(allowedLevels("member", "settings")).toEqual(["none"]);
    expect(allowedLevels("manager", "team")).toEqual(["view"]);
    expect(allowedLevels("admin", "books")).toEqual(["edit"]);
  });

  it("applies stored overrides over the defaults", () => {
    const m = applyOverrides("member", [{ area: "books", can_view: true, can_edit: false }, { area: "pos", can_view: false, can_edit: false }]);
    expect(levelOf(m.books)).toBe("view");
    expect(levelOf(m.pos)).toBe("none");
    expect(levelOf(m.crm)).toBe("edit"); // untouched
  });

  it("ignores overrides that would break the rules (viewer edit, settings for a member, unknown areas, edit without view)", () => {
    const v = applyOverrides("viewer", [{ area: "books", can_view: true, can_edit: true }, { area: "nope", can_view: true, can_edit: true }]);
    expect(levelOf(v.books)).toBe("none");
    const m = applyOverrides("member", [{ area: "settings", can_view: true, can_edit: true }, { area: "books", can_view: false, can_edit: true }]);
    expect(levelOf(m.settings)).toBe("none");
    expect(levelOf(m.books)).toBe("none"); // can_view false hides it whatever edit says
  });

  it("owner and admin cannot be reduced by any override", () => {
    const rows = AREAS.map((area) => ({ area, can_view: false, can_edit: false }));
    for (const a of AREAS) expect(applyOverrides("owner", rows)[a]).toEqual(permissionOf("edit"));
    for (const a of AREAS) expect(applyOverrides("admin", rows)[a]).toEqual(permissionOf("edit"));
  });
});

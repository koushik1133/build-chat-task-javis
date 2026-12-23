import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AREAS, DEFAULT_MATRIX, type Area, type Role } from "@/lib/auth/roles";
import { cannotEdit, isRestricted, markWriteControls, pageEditArea, type EditAccess } from "@/lib/nav/view-only";

const as = (role: Role): EditAccess => ({ role, edit: Object.fromEntries(AREAS.map((a) => [a, DEFAULT_MATRIX[role][a].edit])) as Record<Area, boolean> });

/** Just enough of an element for the selectors view-only.ts uses. */
class El {
  parent: El | null = null;
  constructor(readonly tagName: string, readonly attrs: Record<string, string> = {}, readonly children: (El | string)[] = []) {
    for (const c of children) if (typeof c !== "string") c.parent = this;
  }
  getAttribute = (n: string) => this.attrs[n] ?? null;
  setAttribute = (n: string, v: string) => void (this.attrs[n] = v);
  removeAttribute = (n: string) => void delete this.attrs[n];
  get textContent(): string {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  matches(selector: string): boolean {
    return selector.split(",").some((one) => {
      const m = /^\s*([a-z0-9]*)(?:\[([a-z-]+)(?:="([^"]*)")?\])?\s*$/.exec(one)!;
      return (!m[1] || m[1] === this.tagName) && (!m[2] || (m[2] in this.attrs && (m[3] === undefined || this.attrs[m[2]] === m[3])));
    });
  }
  querySelectorAll(selector: string): El[] {
    return this.children.flatMap((c) => (typeof c === "string" ? [] : [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]));
  }
  querySelector = (selector: string) => this.querySelectorAll(selector)[0] ?? null;
  closest(selector: string): El | null {
    return this.matches(selector) ? this : (this.parent?.closest(selector) ?? null);
  }
}

const h = (tag: string, attrs: Record<string, string> = {}, ...children: (El | string)[]) => new El(tag, attrs, children);
const button = (label: string, attrs: Record<string, string> = {}) => h("button", { "data-button": "", ...attrs }, label);
const icon = (name: string) => h("svg", { class: `lucide lucide-${name} h-4 w-4` });

/** The words of the controls hidden on `page` for this role. */
function hidden(role: Role, page: string, ...children: El[]): string[] {
  const root = h("div", {}, ...children);
  markWriteControls(root as unknown as ParentNode, as(role), page);
  return root.querySelectorAll("[data-writes]").map((e) => e.attrs["aria-label"] ?? e.textContent);
}

describe("controls a role that can only look is not offered", () => {
  it("hides writing controls and leaves reading ones", () => {
    const controls = ["Add member", "Edit", "Delete", "Send", "Record payment", "Save", "Mark paid", "Export CSV", "Download", "View", "Copy link", "Close", "Cancel", "Show details", "Mark all read"].map((l) => button(l));
    expect(hidden("viewer", "/billing", ...controls)).toEqual(["Add member", "Edit", "Delete", "Send", "Record payment", "Save", "Mark paid"]);
    for (const c of controls) c.parent = null;
    expect(hidden("owner", "/billing", ...controls)).toEqual([]);
  });

  it("reads icon buttons, upload areas, switches, menu items and form submits", () => {
    expect(
      hidden(
        "viewer",
        "/crm",
        h("button", { "data-button": "", "aria-label": "Remove Ann" }, icon("trash-2")),
        h("button", { "data-button": "" }, icon("plus"), "Contact"),
        h("div", { "data-creates": "" }, "Drop files here"),
        h("button", { role: "switch", "aria-label": "Weekly digest" }),
        h("div", { role: "menu" }, h("button", { role: "menuitem" }, "Void")),
        h("form", {}, button("Continue", { type: "submit" })),
        h("form", { role: "search" }, button("Go", { type: "submit" }))
      )
    ).toEqual(["Remove Ann", "Contact", "Drop files here", "Weekly digest", "Void", "Continue"]);
  });

  it("leaves tabs, filters and the titles that open a record", () => {
    expect(
      hidden(
        "viewer",
        "/tasks",
        h("button", { role: "tab" }, "Schedule"),
        h("button", { "aria-pressed": "false" }, "Archive"),
        h("button", { class: "text-left font-medium hover:underline" }, "Update the price list"),
        h("button", { class: "font-medium text-primary hover:underline" }, "Order new stock"),
        h("button", {}, h("p", {}, "Send newsletter"), h("p", {}, "Due today")),
        h("a", { href: "/documents/1" }, "Signed contract")
      )
    ).toEqual([]);
  });

  it("goes by the area of the page, not only the role's name", () => {
    expect(hidden("member", "/billing", button("Edit"))).toEqual(["Edit"]);
    expect(hidden("member", "/settings/widgets", button("Save"))).toEqual(["Save"]);
    expect(hidden("member", "/crm", button("Edit"), button("Create invoice"))).toEqual(["Create invoice"]);
    expect(hidden("member", "/pos", button("Take payment"), button("Delete"))).toEqual([]);
    expect(hidden("manager", "/workforce", button("Add shift"))).toEqual(["Add shift"]);
    expect(hidden("manager", "/billing", button("Edit"))).toEqual([]);
  });

  it("lets a subtree belong to another area, or to the person", () => {
    const tree = () => [h("div", { "data-edit-area": "billing" }, button("Delete card")), h("div", { "data-own-action": "" }, button("Delete chat"))];
    expect(hidden("member", "/crm", ...tree())).toEqual(["Delete card"]);
    expect(hidden("viewer", "/crm", ...tree())).toEqual(["Delete card"]);
    expect(hidden("viewer", "/people", button("Add goal"))).toEqual([]);
    expect(hidden("viewer", "/spend", button("New claim"))).toEqual(["New claim"]);
    expect(hidden("member", "/spend", button("New claim"))).toEqual([]);
  });

  it("unhides a control once its words stop writing", () => {
    const b = button("Save");
    const root = h("div", {}, b);
    markWriteControls(root as unknown as ParentNode, as("viewer"), "/crm");
    expect(b.attrs).toHaveProperty("data-writes");
    (b.children as string[])[0] = "View";
    markWriteControls(root as unknown as ParentNode, as("viewer"), "/crm");
    expect(b.attrs).not.toHaveProperty("data-writes");
  });

  it("falls back to the role until the menu has loaded", () => {
    expect(cannotEdit("crm", { role: "viewer" })).toBe(true);
    expect(cannotEdit("crm", { role: "member" })).toBe(false);
    expect(isRestricted(as("owner"))).toBe(false);
    expect(isRestricted(as("member"))).toBe(true);
  });

  it("names an area for every signed-in page", () => {
    const pages = (dir: string, at = ""): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? pages(join(dir, f.name), `${at}/${f.name}`) : f.name === "page.tsx" ? [at] : []));
    const unnamed = pages("src/app/(app)").filter((p) => pageEditArea(p) === null && p !== "/home" && p !== "/spend");
    expect(unnamed).toEqual([]);
  });

  it("is styled away", () => {
    expect(readFileSync("src/app/globals.css", "utf8")).toMatch(/\[data-writes\] \{\s*display: none !important;/);
  });
});

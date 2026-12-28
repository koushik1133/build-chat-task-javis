import { describe, expect, it } from "vitest";
import { cleanParams, conditionMet, conversion, definitionIssues, DefinitionSchema, embedSnippet, safeRedirect, SettingsSchema, starterDefinition, validateAnswers, visibleKeys, visibleSteps, type FormDefinition, type FormField } from "../types";

const f = (p: Partial<FormField> & Pick<FormField, "key" | "type">): FormField => ({ label: p.key, help: "", required: false, options: [], min: null, max: null, purpose: null, param: null, contact_role: null, show_if: null, ...p });

const def: FormDefinition = {
  title: "T",
  intro: "",
  submit_label: "",
  steps: [
    { title: "", fields: [f({ key: "kind", type: "choice", options: ["Repair", "New"], required: true }), f({ key: "model", type: "text", required: true, show_if: { field: "kind", op: "is", value: "repair" } })] },
    { title: "", fields: [f({ key: "serial", type: "text", required: true, show_if: { field: "model", op: "answered", value: "" } })] },
    { title: "", fields: [f({ key: "email", type: "email", required: true }), f({ key: "qty", type: "number", min: 1, max: 5 }), f({ key: "when", type: "date" }), f({ key: "ok", type: "consent", required: true, purpose: "marketing_email" }), f({ key: "src", type: "hidden", param: "ref" })] },
  ],
};

describe("forms", () => {
  it("shows conditional fields only when earlier answers match, and hidden ones do not count later", () => {
    expect([...visibleKeys(def, { kind: "New", model: "X" })]).not.toContain("serial");
    expect([...visibleKeys(def, { kind: "Repair", model: "X" })]).toContain("serial");
    expect(visibleSteps(def, { kind: "New" })).toEqual([0, 2]);
    expect(conditionMet({ field: "a", op: "contains", value: "b" }, { a: ["Abc"] })).toBe(true);
    expect(conditionMet({ field: "a", op: "is_not", value: "x" }, {})).toBe(true);
    expect(conditionMet({ field: "a", op: "contains", value: "" }, { a: "x" })).toBe(false);
  });

  it("drops hidden answers and enforces required only for what is shown", () => {
    const ok = validateAnswers(def, { kind: "New", model: "sneaky", email: "A@B.co", qty: "3", when: "2026-02-28", ok: true, extra: "x" });
    expect(ok.ok).toBe(true);
    expect(ok.answers).toEqual({ kind: "New", email: "a@b.co", qty: 3, when: "2026-02-28", ok: true });
    const bad = validateAnswers(def, { kind: "Repair", email: "nope", qty: "9", when: "2026-02-30" });
    expect(bad.errors).toEqual({ model: "required", email: "email", qty: "range", when: "date", ok: "required" });
    expect(validateAnswers(def, { kind: "Other" }).errors.kind).toBe("choice");
  });

  it("refuses forward references, duplicate keys and empty choices", () => {
    expect(definitionIssues([{ title: "", fields: [f({ key: "a", type: "text", show_if: { field: "b", op: "is", value: "" } }), f({ key: "b", type: "text" })] }])[0]).toMatch(/earlier/);
    expect(definitionIssues([{ title: "", fields: [f({ key: "a", type: "text" }), f({ key: "a", type: "text" })] }])[0]).toMatch(/Two fields/);
    expect(definitionIssues([{ title: "", fields: [f({ key: "a", type: "choice" })] }])[0]).toMatch(/option/);
    expect(DefinitionSchema.safeParse({ ...starterDefinition(), steps: [{ title: "", fields: [f({ key: "constructor", type: "text" })] }] }).success).toBe(false);
    expect(DefinitionSchema.safeParse(starterDefinition()).success).toBe(true);
  });

  it("only allows safe redirects", () => {
    for (const bad of ["javascript:alert(1)", "//evil.example", "/\\evil.example", "http://x.example", "https://u:p@x.example", "https://x", "data:text/html,x", "/a b", "\thttps://x.example"]) expect(safeRedirect(bad), bad).toBe(bad === "\thttps://x.example" ? "https://x.example/" : null);
    expect(safeRedirect("/thanks")).toBe("/thanks");
    expect(safeRedirect("https://x.example/ok")).toBe("https://x.example/ok");
    expect(SettingsSchema.safeParse({ redirect_url: "javascript:alert(1)" }).success).toBe(false);
  });

  it("keeps only asked-for link values, escapes the embed code, and reports conversion", () => {
    expect(cleanParams(def, { utm_source: " ads ", ref: "p\u0000x", other: "no", __proto__: "x" })).toEqual({ utm_source: "ads", ref: "p x" });
    expect(embedSnippet("https://a.test", "o", "s", `"><script>`)).not.toContain("<script>");
    expect(conversion(0, 3)).toBeNull();
    expect(conversion(8, 3)).toBe(37.5);
    expect(conversion(1, 3)).toBe(100);
  });
});

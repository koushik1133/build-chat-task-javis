import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PurchaseOrderPatchSchema } from "@/lib/procurement/purchase-orders";
import { partialOf } from "@/lib/validation/partial";

const Form = z.object({ name: z.string().trim().min(1), active: z.boolean().default(true), tags: z.array(z.string()).default([]), n: z.preprocess((v) => v ?? 7, z.number()) }).strict();

describe("partialOf", () => {
  it("leaves a missing field out instead of filling in its default", () => {
    expect(partialOf(Form).parse({})).toEqual({});
    expect(partialOf(Form).parse({ name: " A " })).toEqual({ name: "A" });
  });

  it("still checks what was sent, says what is wrong with it, and refuses unknown fields", () => {
    const bad = partialOf(Form).safeParse({ name: "" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]).toMatchObject({ path: ["name"], code: "too_small" });
    expect(partialOf(Form).safeParse({ other: 1 }).success).toBe(false);
  });

  it("keeps every kind of default out, and the checks written after one", () => {
    const Tricky = z.object({
      pre: z.string().prefault("x"),
      nullable: z.number().default(1).nullable(),
      upper: z.string().default("a").transform((v) => v.toUpperCase()),
      even: z.number().default(2).refine((v) => v % 2 === 0, "Must be even"),
    });
    expect(partialOf(Tricky).parse({})).toEqual({});
    expect(partialOf(Tricky).parse({ nullable: null, upper: "b", even: 4 })).toEqual({ nullable: null, upper: "B", even: 4 });
    expect(partialOf(Tricky).safeParse({ even: 3 }).error?.issues).toMatchObject([{ path: ["even"], message: "Must be even" }]);
  });

  it("names the exact nested value that is wrong", () => {
    const Order = z.object({ lines: z.array(z.object({ qty: z.number(), unit: z.enum(["each", "box"]).default("each") })).default([]) }).strict();
    expect(partialOf(Order).parse({ lines: [{ qty: 1 }] })).toEqual({ lines: [{ qty: 1, unit: "each" }] });
    const bad = partialOf(Order).safeParse({ lines: [{ qty: 1 }, { qty: null, unit: "crate" }] });
    expect(bad.error?.issues).toMatchObject([
      { path: ["lines", 1, "qty"], code: "invalid_type", expected: "number" },
      { path: ["lines", 1, "unit"], code: "invalid_value" },
    ]);
    const item = { name: "Bolt", qty: 1, unit_cost_minor: 100 };
    const po = PurchaseOrderPatchSchema.safeParse({ items: [item, { ...item, qty: null }] });
    expect(po.error?.issues.map((i) => i.path)).toContainEqual(["items", 1, "qty"]);
    expect(PurchaseOrderPatchSchema.parse({})).toEqual({});
  });

  it("is what the app uses everywhere", () => {
    const uses = execFileSync("git", ["grep", "-lF", ".partial()", "--", "src"], { encoding: "utf8" }).trim().split("\n");
    expect(uses.filter((f) => !f.startsWith("src/lib/validation/"))).toEqual([]);
  });
});

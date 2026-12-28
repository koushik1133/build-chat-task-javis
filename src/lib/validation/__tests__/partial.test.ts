import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { z } from "zod";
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

  it("is what the app uses everywhere", () => {
    const uses = execFileSync("git", ["grep", "-lF", ".partial()", "--", "src"], { encoding: "utf8" }).trim().split("\n");
    expect(uses.filter((f) => !f.startsWith("src/lib/validation/"))).toEqual([]);
  });
});

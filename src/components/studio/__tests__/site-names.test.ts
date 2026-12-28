import { describe, expect, it } from "vitest";
import { siteNames } from "../site-names";

const site = (id: string, title: string, created_at: string) => ({ id, title, created_at });

describe("names in the site list", () => {
  it("numbers sites that share a name, oldest first, whatever order they arrive in", () => {
    const names = siteNames([site("c", "Fern", "2026-03-01"), site("a", "Fern", "2026-01-01"), site("b", "fern ", "2026-02-01"), site("d", "Moss", "2026-01-01")]);
    expect([names.get("a"), names.get("b"), names.get("c"), names.get("d")]).toEqual(["Fern", "fern  (2)", "Fern (3)", "Moss"]);
  });

  it("does not repeat a number already typed into a title", () => {
    const names = siteNames([site("a", "Fern", "2026-01-01"), site("b", "Fern (2)", "2026-02-01"), site("c", "Fern", "2026-03-01")]);
    expect(new Set(names.values()).size).toBe(3);
    expect(names.get("c")).toBe("Fern (3)");
  });
});

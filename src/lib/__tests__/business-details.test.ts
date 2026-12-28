import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ row: null as Record<string, string | null> | null, writes: [] as unknown[][] }));
vi.mock("@/lib/dsql", () => ({
  queryOne: vi.fn(async () => db.row),
  query: vi.fn(async (_sql: string, params: unknown[]) => (db.writes.push(params), [])),
}));

import { getBusinessDetails, saveBusinessDetails } from "@/lib/business-details";

beforeEach(() => {
  db.row = null;
  db.writes = [];
});

describe("business details", () => {
  it("starts empty", async () => {
    expect(await getBusinessDetails("d")).toEqual({ description: "", kind: "", area: "" });
  });

  it("shows setup's short code in words, and keeps the code when it is not changed", async () => {
    db.row = { industry: "salon", product_desc: null, geography: "Leeds" };
    const shown = await getBusinessDetails("d");
    expect(shown.kind).toBe("Hair and beauty");
    await saveBusinessDetails("d", "Willow", { ...shown, description: "Calm cuts." });
    expect(db.writes[0]).toEqual(["d", "Willow", "salon", "Leeds", "Calm cuts."]);
  });

  it("saves the owner's own words for the kind of business", async () => {
    db.row = { industry: "salon", product_desc: "", geography: "" };
    await saveBusinessDetails("d", "Willow", { description: "", kind: "Barber", area: "" });
    expect(db.writes[0][2]).toBe("Barber");
  });
});

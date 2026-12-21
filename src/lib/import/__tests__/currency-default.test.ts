import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/dsql", () => ({ query: (...a: unknown[]) => query(...a), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn() }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));
vi.mock("@/lib/org-settings", () => ({ getOrgSettings: async () => ({ locale: "en", currency: "JPY", timezone: "UTC" }) }));

import { runImport } from "@/lib/import/run";
import type { ImportTarget, NormalisedRow } from "@/lib/import/targets";

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([]);
});

function target(captured: NormalisedRow[][]): ImportTarget {
  return {
    key: "products",
    label: "Products",
    description: "",
    table: "products",
    area: "billing",
    dedupeKey: ["name"],
    fields: [
      { key: "name", label: "Name", type: "string", required: true, synonyms: [] },
      { key: "price", label: "Price", type: "money", synonyms: [] },
      { key: "currency", label: "Currency", type: "string", synonyms: [] },
    ],
    existingKeys: async () => new Set<string>(),
    insert: async (_d, rows) => void captured.push(rows),
  };
}

describe("import without a currency column", () => {
  it("reads amounts and stamps rows in the workspace currency (JPY has no minor unit)", async () => {
    const got: NormalisedRow[][] = [];
    const res = await runImport("org1", target(got), ["Name", "Price"], [["Tea", "1200"]], { name: "Name", price: "Price" }, { recordJob: false });
    expect(res.inserted).toBe(1);
    expect(got[0][0]).toMatchObject({ name: "Tea", price: 1200, currency: "JPY" });
  });

  it("keeps a currency that the file gives, and uses it for that row's amount", async () => {
    const got: NormalisedRow[][] = [];
    await runImport("org1", target(got), ["Name", "Price", "Ccy"], [["Tea", "12.50", "usd"]], { name: "Name", price: "Price", currency: "Ccy" }, { recordJob: false });
    expect(got[0][0]).toMatchObject({ price: 1250, currency: "USD" });
  });
});

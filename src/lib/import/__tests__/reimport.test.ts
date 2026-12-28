import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/dsql", () => ({ query: (...a: unknown[]) => query(...a), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn() }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));
vi.mock("@/lib/money/workspace-currency", () => ({ getWorkspaceCurrency: async () => "GBP" }));

import { coerceValue, runImport, toIsoDate } from "@/lib/import/run";
import { IMPORT_TARGETS, type ImportTarget, type NormalisedRow } from "@/lib/import/targets";

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([]);
});

function capture(target: ImportTarget, saved: NormalisedRow[]): ImportTarget {
  return { ...target, insert: async (_d, rows) => void saved.push(...rows) };
}

describe("importing the same file twice", () => {
  it("does not add a contact who has only a phone number again", async () => {
    query.mockImplementation(async (sql: string) => (/FROM crm_contacts/.test(sql) ? [{ email: null, full_name: "Ana  Diaz", phone: "+44 7700 900123" }] : []));
    const saved: NormalisedRow[] = [];
    const res = await runImport("org", capture(IMPORT_TARGETS.crm_contacts, saved), ["Name", "Phone"], [["ana diaz", "+447700900123"], ["Ben Kay", "+44 7700 900999"], ["Ben Kay", "+44 7700 900999"]], { full_name: "Name", phone: "Phone" }, { recordJob: false });
    expect(saved.map((r) => r.full_name)).toEqual(["Ben Kay"]);
    expect(res.skipped).toBe(2);
    expect(res.errors.map((e) => e.message)).toEqual(["Duplicate of an existing record (name+phone).", "Duplicate within the file (name+phone)."]);
  });

  it("does not add a product without a SKU, and its opening stock, again", async () => {
    query.mockImplementation(async (sql: string) =>
      /FROM products/.test(sql)
        ? [
            { sku: null, name: "Mug", kind: "product", unit_price_minor: "950", deleted_at: null },
            { sku: null, name: "Old cup", kind: "product", unit_price_minor: "500", deleted_at: "2026-01-01" },
          ]
        : []
    );
    const saved: NormalisedRow[] = [];
    const res = await runImport("org", capture(IMPORT_TARGETS.products, saved), ["Name", "Price", "Stock"], [["Mug", "9.50", "12"], ["Old cup", "5.00", "1"], ["Mug", "12.00", "3"]], { name: "Name", unit_price_minor: "Price", stock_on_hand: "Stock" }, { recordJob: false });
    expect(saved.map((r) => [r.name, r.unit_price_minor])).toEqual([["Old cup", 500], ["Mug", 1200]]);
    expect(res.skipped).toBe(1);
  });
});

describe("tasks", () => {
  it("writes a batch in one statement, dated or not, so a retry cannot repeat half of it", async () => {
    await IMPORT_TARGETS.tasks.insert("org", [{ title: "A" }, { title: "B", created_at: "2026-01-02T00:00:00.000Z" }]);
    expect(query).toHaveBeenCalledTimes(1);
    const params = query.mock.calls[0][1] as unknown[];
    expect(params).toHaveLength(8);
    expect(params[3]).toEqual(expect.stringMatching(/^\d{4}-/));
    expect(params[7]).toBe("2026-01-02T00:00:00.000Z");
  });
});

describe("cell values", () => {
  it("rejects a date that does not exist instead of moving it to another day", () => {
    for (const bad of ["31/02/2026", "2026-02-30", "2026-13-01", "13/13/2026", "2026-01-01 25:00", "2026-02-30T10:00:00Z"]) expect(toIsoDate(bad, false)).toBeNull();
    expect(toIsoDate("29/02/2028", false)).toBe("2028-02-29");
    expect(toIsoDate("2026-03-05 14:30", true)).toBe("2026-03-05T14:30:00.000Z");
  });

  it("removes the apostrophe our own export adds before = + - @", () => {
    const phone = { key: "phone", label: "Phone", type: "phone" as const, synonyms: [] };
    const num = { key: "stock", label: "Stock", type: "number" as const, synonyms: [] };
    const text = { key: "name", label: "Name", type: "string" as const, synonyms: [] };
    expect(coerceValue("'+44 7700 900123", phone).value).toBe("+44 7700 900123");
    expect(coerceValue("'-5", num).value).toBe(-5);
    expect(coerceValue("'quoted' name", text).value).toBe("'quoted' name");
  });
});

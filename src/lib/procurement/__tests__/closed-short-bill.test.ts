import { describe, expect, it, vi } from "vitest";

/** A purchase order closed short is billed for what arrived, not for what was ordered. */
vi.mock("@/lib/dsql", () => ({ query: vi.fn(), queryOne: vi.fn(), withRetry: vi.fn() }));

import { deliveredLines } from "@/lib/procurement/bills";

const line = (product_id: string | null, qty: number, description = "x") => ({ ...(product_id ? { product_id } : {}), qty, description, unit_minor: 100, tax_rate_bp: 0 });

describe("deliveredLines", () => {
  it("cuts product lines to the delivered units, shares them across repeated lines and keeps fees", () => {
    const out = deliveredLines([line("a", 10), line(null, 1, "Freight"), line("a", 5), line("b", 3)], new Map([["a", 12]]));
    expect(out.map((l) => [l.product_id ?? null, l.qty])).toEqual([["a", 10], [null, 1], ["a", 2]]);
  });
});

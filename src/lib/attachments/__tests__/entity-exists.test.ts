import { beforeEach, describe, expect, it, vi } from "vitest";

const queryOne = vi.fn();
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: (...a: unknown[]) => queryOne(...a) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));

import { entityExists } from "../store";

describe("entityExists", () => {
  beforeEach(() => queryOne.mockReset().mockResolvedValue(null));

  it("does not find a deleted record, so nothing can be attached to it", async () => {
    expect(await entityExists("org", "record", "r1")).toBe(false);
    expect(queryOne.mock.calls[0][0]).toContain("deleted_at IS NULL");
    expect(queryOne.mock.calls[0][1]).toEqual(["org", "r1"]);
  });

  it("leaves kinds without a deleted mark alone", async () => {
    queryOne.mockResolvedValue({ ok: 1 });
    expect(await entityExists("org", "invoice", "i1")).toBe(true);
    expect(queryOne.mock.calls[0][0]).not.toContain("deleted_at");
  });
});

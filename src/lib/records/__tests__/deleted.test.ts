import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();
const emitEvent = vi.fn();
vi.mock("@/lib/dsql", () => ({ query: (...a: unknown[]) => query(...a), queryOne: (...a: unknown[]) => queryOne(...a) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: (...a: unknown[]) => emitEvent(...a) }));

import { getRecord, listDeletedRecords, moveRecord, restoreRecord, updateRecord } from "../store";
import type { RecordType } from "../types";

const type = { id: "t1", slug: "cases", name: "Cases", fields: [], stages: [{ key: "new", label: "New" }, { key: "done", label: "Done" }], views: {} } as unknown as RecordType;
const row = { id: "r1", user_id: "org", type_id: "t1", title: "Case 1", stage: "new", data: "{}", summary: null, contact_id: null, amount_minor: null, currency: null, due_at: null, assigned_to: null, deleted_at: null, created_at: "", updated_at: "" };

describe("deleted records", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryOne.mockResolvedValue(null);
    query.mockResolvedValue([]);
  });

  it("are not found by id", async () => {
    expect(await getRecord("org", "r1")).toBeNull();
    expect(queryOne.mock.calls[0][0]).toContain("deleted_at IS NULL");
  });

  it("cannot be edited or moved, even when deleted between the read and the write", async () => {
    for (const change of [() => updateRecord("org", type, "r1", { title: "X" }), () => moveRecord("org", type, "r1", "done")]) {
      queryOne.mockReset().mockResolvedValueOnce(row).mockResolvedValue(null);
      await expect(change()).rejects.toThrow("Record not found");
      expect(queryOne.mock.calls[1][0]).toMatch(/^UPDATE records[\s\S]*deleted_at IS NULL/);
    }
    expect(emitEvent).not.toHaveBeenCalled();
  });

  it("are listed on their own", async () => {
    await listDeletedRecords("org", type);
    expect(query.mock.calls[0][0]).toContain("deleted_at IS NOT NULL");
    expect(query.mock.calls[0][1]).toEqual(["org", "t1", 200]);
  });

  it("come back with a line in the timeline; a live or unknown record is left alone", async () => {
    expect(await restoreRecord("org", type, "r1", "u1")).toBeNull();
    expect(queryOne).toHaveBeenCalledTimes(1);
    queryOne.mockReset().mockResolvedValueOnce(row).mockResolvedValueOnce({ id: "a1" });
    expect(await restoreRecord("org", type, "r1", "u1")).toMatchObject({ id: "r1", title: "Case 1" });
    expect(queryOne.mock.calls[0][1]).toEqual(["r1", "org", "t1"]);
    expect(queryOne.mock.calls[1][1]).toEqual(expect.arrayContaining(["restored", "u1"]));
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ tables: [] as string[], sent: [] as string[], listFails: false }));
vi.mock("@/lib/dsql", () => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    db.sent.push(sql);
    await Promise.resolve();
    if (!params.length) {
      if (db.listFails) throw new Error("catalog cannot be listed");
      return db.tables.map((n) => ({ n }));
    }
    const name = String(params[0]).replace(/^public\./, "");
    if (sql.includes("to_regclass")) return [{ ok: db.tables.includes(name) }];
    return db.tables.includes(name) ? [{ n: name }] : [];
  }),
}));

import { resetTableExistsCache, tableExists } from "../table-exists";

beforeEach(() => {
  vi.useFakeTimers();
  resetTableExistsCache();
  db.tables = ["invoices", "quotes", "tickets"];
  db.sent = [];
  db.listFails = false;
});
afterEach(() => vi.useRealTimers());

describe("tableExists", () => {
  it("answers any number of names asked at once with one catalog query", async () => {
    const names = ["invoices", "quotes", "tickets", "nope_a", "nope_b", "invoices"];
    expect(await Promise.all(names.map(tableExists))).toEqual([true, true, true, false, false, true]);
    expect(await tableExists("quotes")).toBe(true);
    expect(await tableExists("nope_a")).toBe(false);
    expect(db.sent).toHaveLength(1);
  });

  it("sees a newly migrated table without a restart, even one already asked about", async () => {
    expect(await tableExists("shipments")).toBe(false);
    db.tables.push("shipments");
    vi.advanceTimersByTime(5_000);
    expect(await tableExists("shipments")).toBe(true);
    expect(db.sent).toHaveLength(2);
  });

  it("re-reads the catalog after a minute, so a dropped table is noticed", async () => {
    expect(await tableExists("tickets")).toBe(true);
    db.tables = ["invoices"];
    vi.advanceTimersByTime(59_000);
    expect(await tableExists("tickets")).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(await tableExists("tickets")).toBe(false);
  });

  it("falls back to asking per name when the catalog cannot be listed", async () => {
    db.listFails = true;
    expect(await tableExists("invoices")).toBe(true);
    expect(await tableExists("nope")).toBe(false);
    const after = db.sent.length;
    expect(await tableExists("invoices")).toBe(true);
    expect(db.sent).toHaveLength(after);
    db.listFails = false;
    vi.advanceTimersByTime(60_000);
    expect(await tableExists("invoices")).toBe(true);
  });

  it("never queries for something that is not a table name", async () => {
    expect(await tableExists("a; drop table x")).toBe(false);
    expect(db.sent).toEqual([]);
  });
});

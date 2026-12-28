import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countsAsApplied, plainAddColumn, supersededStatements } from "../../../../scripts/upgrade-rules.mjs";

const sent: string[] = [];
const recorded = new Set<string>();
let refuse: (sql: string) => string | null = () => null;

vi.mock("@/lib/dsql", () => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith("SELECT hash FROM schema_migrations")) return [];
    if (sql.startsWith("INSERT INTO schema_migrations")) {
      recorded.add(String(params[0]));
      return [];
    }
    sent.push(sql);
    const error = refuse(sql);
    if (error) throw new Error(error);
    return [];
  }),
}));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => true }));

describe("upgrading a hosted database", () => {
  beforeEach(() => {
    sent.length = 0;
    recorded.clear();
    refuse = () => null;
    vi.stubEnv("DSQL_ENDPOINT", "cluster.example.invalid");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("takes defaults and 'required' off added columns and leaves everything else alone", () => {
    expect(plainAddColumn("ALTER TABLE a ADD COLUMN IF NOT EXISTS s TEXT DEFAULT 'new'")).toBe("ALTER TABLE a ADD COLUMN IF NOT EXISTS s TEXT");
    expect(plainAddColumn("ALTER TABLE a ADD COLUMN IF NOT EXISTS n BOOLEAN NOT NULL DEFAULT FALSE")).toBe("ALTER TABLE a ADD COLUMN IF NOT EXISTS n BOOLEAN");
    expect(plainAddColumn("ALTER TABLE a ADD COLUMN IF NOT EXISTS t TIMESTAMPTZ DEFAULT NOW()")).toBe("ALTER TABLE a ADD COLUMN IF NOT EXISTS t TIMESTAMPTZ");
    const create = "CREATE TABLE IF NOT EXISTS a (s TEXT NOT NULL DEFAULT 'x')";
    expect(plainAddColumn(create)).toBe(create);
  });

  it("only treats 'does not exist' as done when something was being dropped", () => {
    expect(countsAsApplied("DROP INDEX x", 'index "x" does not exist')).toBe(true);
    expect(countsAsApplied("ALTER TABLE a ADD COLUMN b TEXT", 'relation "a" does not exist')).toBe(false);
    expect(countsAsApplied("CREATE TABLE a (id TEXT)", 'relation "a" already exists')).toBe(true);
  });

  it("skips statements that a later one replaces", () => {
    const list = ["CREATE INDEX IF NOT EXISTS i ON t(a)", "CREATE UNIQUE INDEX ASYNC IF NOT EXISTS u ON t(b) WHERE b IS NOT NULL", "DROP INDEX IF EXISTS u", "CREATE INDEX ASYNC IF NOT EXISTS i ON t(a)", "CREATE INDEX ON t(c)"];
    expect([...supersededStatements(list)].sort()).toEqual([0, 1]);
  });

  it("never sends what the database refuses, out of everything in the schema files", async () => {
    const { runPendingMigrations } = await import("@/lib/db/migrate");
    const run = await runPendingMigrations({ budgetMs: 60_000 });
    expect(run.failed).toEqual([]);
    expect(run.remaining).toBe(0);
    expect(sent.filter((s) => /^ALTER\s+TABLE[\s\S]*\bADD\s+COLUMN\b[\s\S]*\b(DEFAULT|NOT\s+NULL)\b/i.test(s))).toEqual([]);
    expect(sent.filter((s) => /^CREATE\s+(UNIQUE\s+)?INDEX\b[\s\S]*\sWHERE\s/i.test(s))).toEqual([]);
    expect(sent.filter((s) => /^CREATE\s+(UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS/i.test(s))).toEqual([]);
  });

  it("builds again the indexes the older tool recorded without building", async () => {
    const { loadStatements } = await import("@/lib/db/migrate");
    const list = loadStatements().map((s) => s.replace(/\s+/g, " "));
    // A column with a default was refused, and an index on it then failed with "does not exist", which the older
    // tool counted as done. Such an index needs a later statement worded differently, so that it runs.
    const stale: string[] = [];
    let indexes = 0;
    for (const sql of list) {
      const refused = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) .*\b(DEFAULT|NOT NULL)\b/i.exec(sql);
      if (!refused) continue;
      const [, table, column] = refused;
      const plain = list.reduce((found, s, at) => (s.startsWith(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} `) ? at : found), -1);
      const before = list.slice(0, plain);
      const onColumn = new RegExp(`^CREATE (?:UNIQUE )?INDEX ASYNC IF NOT EXISTS (\\w+) ON (?:public\\.)?${table} ?\\([^)]*\\b${column}\\b`, "i");
      for (const name of new Set(before.flatMap((s) => onColumn.exec(s)?.[1] ?? []))) {
        indexes++;
        if (!list.slice(plain + 1).some((s) => onColumn.exec(s)?.[1] === name && !before.includes(s))) stale.push(name);
      }
    }
    expect(indexes).toBeGreaterThan(0);
    expect(stale).toEqual([]);
  });

  it("carries on after failures, and does not record a change that did not happen", async () => {
    const { runPendingMigrations, hashStatement, loadStatements } = await import("@/lib/db/migrate");
    const broken = loadStatements().filter((s) => /^ALTER TABLE/i.test(s)).slice(0, 8);
    refuse = (sql) => (broken.includes(sql) ? 'relation "gone" does not exist' : null);
    const run = await runPendingMigrations({ budgetMs: 60_000 });
    expect(run.failed.length).toBeGreaterThan(5);
    expect(run.remaining).toBeGreaterThan(5);
    for (const s of broken) expect(recorded.has(hashStatement(s))).toBe(false);
    // The last statement in the files was still reached.
    expect(recorded.has(hashStatement(loadStatements().at(-1)!))).toBe(true);
  });
});

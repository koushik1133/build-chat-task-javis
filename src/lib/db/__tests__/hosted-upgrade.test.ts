import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyStatements, batchLimit, countsAsApplied, plainAddColumn, statementFor, supersededStatements } from "../../../../scripts/upgrade-rules.mjs";

const sent: string[] = [];
const recorded = new Set<string>();
let refuse: (sql: string) => string | null = () => null;

vi.mock("@/lib/dsql", () => ({
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith("SELECT hash FROM schema_migrations")) return [];
    if (sql.startsWith("INSERT INTO schema_migrations")) {
      for (const p of params) recorded.add(String(p));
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
    expect([...supersededStatements(["CREATE INDEX ASYNC IF NOT EXISTS i ON t(a)", "DROP INDEX IF EXISTS i", "CREATE INDEX ASYNC IF NOT EXISTS i ON t(b)"])]).toEqual([0]);
  });

  it("takes the direction off index columns on a hosted database only", () => {
    const sql = "CREATE INDEX ASYNC IF NOT EXISTS i ON t (a, desc_text, b DESC)";
    expect(statementFor(sql, false)).toBe("CREATE INDEX ASYNC IF NOT EXISTS i ON t (a, desc_text, b)");
    expect(statementFor(sql, true)).toBe("CREATE INDEX IF NOT EXISTS i ON t (a, desc_text, b DESC)");
    expect(statementFor("UPDATE t SET a = 1 WHERE id IN (SELECT id FROM t ORDER BY a DESC LIMIT 5)", false)).toContain("DESC");
  });

  it("never sends what the database refuses, out of everything in the schema files", async () => {
    const { runPendingMigrations } = await import("@/lib/db/migrate");
    const run = await runPendingMigrations({ budgetMs: 60_000 });
    expect(run.failed).toEqual([]);
    expect(run.remaining).toBe(0);
    expect(sent.filter((s) => /^ALTER\s+TABLE[\s\S]*\bADD\s+COLUMN\b[\s\S]*\b(DEFAULT|NOT\s+NULL)\b/i.test(s))).toEqual([]);
    expect(sent.filter((s) => /^CREATE\s+(UNIQUE\s+)?INDEX\b[\s\S]*\sWHERE\s/i.test(s))).toEqual([]);
    expect(sent.filter((s) => /^CREATE\s+(UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS/i.test(s))).toEqual([]);
    expect(sent.filter((s) => /^CREATE\s+(UNIQUE\s+)?INDEX\b[\s\S]*\b(ASC|DESC)\b/i.test(s))).toEqual([]);
    // Every table and column is asked for before the first index.
    const firstIndex = sent.findIndex((s) => /^CREATE\s+(UNIQUE\s+)?INDEX/i.test(s));
    expect(sent.slice(firstIndex).filter((s) => /^(CREATE|ALTER)\s+TABLE/i.test(s))).toEqual([]);
  });

  it("sends no hosted-only wording to a plain Postgres set with DATABASE_URL", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@db.example.invalid:6543/postgres");
    const { runPendingMigrations } = await import("@/lib/db/migrate");
    expect(await runPendingMigrations({ budgetMs: 60_000 })).toMatchObject({ failed: [], remaining: 0, building: 0 });
    expect(sent.filter((s) => /^CREATE\s+(UNIQUE\s+)?INDEX/i.test(s)).length).toBeGreaterThan(100);
    expect(sent.filter((s) => /\bASYNC\b/i.test(s))).toEqual([]);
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

/** A stand-in for the hosted database: index builds run in the background and are listed as unusable until finished. */
class Cluster {
  recorded = new Set<string>();
  sent: string[] = [];
  indexes = new Map<string, { valid: boolean; def: string }>([["schema_migrations_pkey", { valid: true, def: "CREATE UNIQUE INDEX schema_migrations_pkey ON public.schema_migrations USING btree_index (hash)" }]]);
  jobs: Array<{ job_id: string; status: string; details: string | null; object_name: string }> = [];
  /** Whether it lets its indexes be listed. */
  lists = true;
  /** How many times the builds are looked at before they finish. */
  looks = 1;
  breaks = new Set<string>();
  dropConnectionAt = -1;
  staleEnquiries = 0;
  private unnamed = 0;

  query = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> => {
    if (sql.startsWith("SELECT hash")) return [...this.recorded].map((hash) => ({ hash }));
    if (sql.startsWith("INSERT INTO schema_migrations")) return params.forEach((p) => this.recorded.add(String(p))), [];
    if (sql.includes("sys.jobs")) {
      if (this.looks-- <= 0) this.finish();
      return this.jobs.map((j) => ({ ...j }));
    }
    if (sql.includes("pg_index") && !this.lists) throw new Error("permission denied for view pg_indexes");
    if (sql.includes("pg_index")) return [...this.indexes].map(([name, x]) => ({ name, ...x }));
    if (this.sent.length === this.dropConnectionAt) {
      this.dropConnectionAt = -1;
      throw new Error("Connection terminated unexpectedly");
    }
    this.sent.push(sql);
    if (sql.startsWith("UPDATE site_leads")) {
      const n = Math.min(batchLimit(sql.replace(/ RETURNING.*$/, "")) ?? 0, this.staleEnquiries);
      this.staleEnquiries -= n;
      return Array.from({ length: n }, () => ({ changed: 1 }));
    }
    const index = /^CREATE (?:UNIQUE )?INDEX ASYNC (?:IF NOT EXISTS )?(?:(\w+) )?ON (.*)$/.exec(sql);
    if (!index) return [];
    const name = index[1] ?? `auto_${++this.unnamed}`;
    if (this.indexes.has(name)) return [];
    this.indexes.set(name, { valid: false, def: `CREATE INDEX ${name} ON public.${index[2].replace(" (", " USING btree_index (")}` });
    const job = { job_id: `job-${name}`, status: "processing", details: null, object_name: `public.${name}` };
    this.jobs.push(job);
    return [{ job_id: job.job_id }];
  };

  finish() {
    for (const j of this.jobs) {
      const name = j.object_name.replace("public.", "");
      if (j.status !== "processing") continue;
      j.status = this.breaks.has(name) ? "failed" : "completed";
      if (j.status === "failed") j.details = "found duplicate key values";
      else this.indexes.get(name)!.valid = true;
    }
  }

  run(statements: string[], opts: { deadline?: number; stallMs?: number; base?: number } = {}) {
    return applyStatements({ entries: statements.map((sql, i) => ({ sql, base: i < (opts.base ?? 0) })), hashOf: (s) => s, query: this.query, local: false, tableExists: async () => true, pollMs: 1, ...opts });
  }
}

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS t (id TEXT PRIMARY KEY)",
  "CREATE INDEX ASYNC IF NOT EXISTS i1 ON t (a, b DESC)",
  "CREATE UNIQUE INDEX ASYNC IF NOT EXISTS u1 ON t (a)",
  "ALTER TABLE t ADD COLUMN IF NOT EXISTS a TEXT",
  "CREATE TABLE IF NOT EXISTS t2 (id TEXT PRIMARY KEY)",
];

describe("index builds on a hosted database", () => {
  it("asks for all of them without waiting, tables and columns first, and records them once they are finished", async () => {
    const c = new Cluster();
    c.looks = 3;
    const run = await c.run(SCHEMA);
    expect(run).toMatchObject({ applied: 5, failed: [], building: 0, remaining: 0 });
    expect(c.sent.map((s) => s.split(" ").slice(0, 2).join(" "))).toEqual(["CREATE TABLE", "CREATE TABLE", "ALTER TABLE", "CREATE UNIQUE", "CREATE INDEX"]);
    expect(c.sent.at(-1)).toBe("CREATE INDEX ASYNC IF NOT EXISTS i1 ON t (a, b)");
    expect(c.recorded).toEqual(new Set(SCHEMA));
  });

  it("leaves a build that is still going unrecorded, and the next run checks it instead of assuming it worked", async () => {
    const c = new Cluster();
    c.looks = 1_000_000;
    const first = await c.run(SCHEMA, { stallMs: 5 });
    expect(first).toMatchObject({ failed: [], building: 2, remaining: 2 });
    expect(c.recorded.has(SCHEMA[1])).toBe(false);

    c.breaks.add("u1");
    c.finish();
    const asked = c.sent.length;
    const second = await c.run(SCHEMA);
    expect(second).toMatchObject({ building: 0, remaining: 1 });
    expect(second.failed).toHaveLength(1);
    expect(second.failed[0].error).toContain("The index u1 was not built: found duplicate key values");
    expect(second.failed[0].error).toContain("DROP INDEX u1");
    // Nothing is asked for again, and nothing is dropped.
    expect(c.sent.length).toBe(asked);
    expect((await c.run(SCHEMA)).failed).toHaveLength(1);
  });

  it("reports an unusable index even when the record of its build is gone", async () => {
    const c = new Cluster();
    c.indexes.set("u1", { valid: false, def: "CREATE UNIQUE INDEX u1 ON public.t USING btree_index (a)" });
    const run = await c.run(SCHEMA);
    expect(run.failed.map((f) => f.statement)).toEqual(["CREATE UNIQUE INDEX ASYNC IF NOT EXISTS u1 ON t (a)"]);
    expect(c.recorded.has(SCHEMA[2])).toBe(false);
  });

  it("does not take a build that is still going for finished when indexes cannot be listed", async () => {
    const c = new Cluster();
    c.lists = false;
    c.looks = 1_000_000;
    expect(await c.run(SCHEMA, { stallMs: 5 })).toMatchObject({ failed: [], building: 2, remaining: 2 });
    // The statement is accepted again, without a job of its own.
    expect(await c.run(SCHEMA, { stallMs: 5 })).toMatchObject({ failed: [], building: 2, remaining: 2 });
    c.finish();
    expect(await c.run(SCHEMA)).toMatchObject({ failed: [], building: 0, remaining: 0 });
  });

  it("carries on after the connection closes", async () => {
    for (let at = 0; at < 5; at++) {
      const c = new Cluster();
      c.dropConnectionAt = at;
      expect(await c.run(SCHEMA)).toMatchObject({ applied: 5, failed: [], remaining: 0 });
    }
  });

  it("makes an unnamed index of the base schema once: not where it exists, and not again after an interruption", async () => {
    const base = ["CREATE TABLE IF NOT EXISTS s (id TEXT PRIMARY KEY)", "CREATE INDEX ASYNC ON s (user_id, updated_at)"];
    const old = new Cluster();
    old.indexes.set("s_old_idx", { valid: true, def: "CREATE INDEX s_old_idx ON public.s USING btree_index (user_id, updated_at DESC)" });
    expect(await old.run(base, { base: 2 })).toMatchObject({ failed: [], remaining: 0 });
    expect(old.sent).toEqual([base[0]]);

    // Stopped after the tables: the index is still made by the next run.
    const fresh = new Cluster();
    fresh.recorded.add(base[0]);
    expect(await fresh.run(base, { base: 2 })).toMatchObject({ applied: 1, remaining: 0 });
    fresh.recorded.delete(base[1]);
    await fresh.run(base, { base: 2 });
    expect(fresh.sent).toEqual([base[1]]);
  });

  it("does not take an index for finished when a later statement drops the one of that name", async () => {
    const c = new Cluster();
    c.looks = 0;
    c.indexes.set("i", { valid: true, def: "CREATE INDEX i ON public.t USING btree_index (a)" });
    const list = ["DROP INDEX IF EXISTS i", "CREATE UNIQUE INDEX ASYNC IF NOT EXISTS i ON t (a, b)"];
    await c.run(list);
    expect(c.sent).toEqual(list);
  });

  it("repeats a limited update until nothing is left, and fills in enquiries on every run", async () => {
    const sql = "UPDATE site_leads SET status = 'new' WHERE id IN (SELECT id FROM site_leads WHERE status IS NULL LIMIT 1000)";
    const c = new Cluster();
    c.staleEnquiries = 2500;
    expect(await c.run([sql])).toMatchObject({ applied: 1, remaining: 0 });
    expect(c.staleEnquiries).toBe(0);
    expect(c.sent).toHaveLength(3);
    // The version of the app before this one saved more of them before the new one was live.
    c.staleEnquiries = 7;
    expect(await c.run([sql])).toMatchObject({ applied: 0, failed: [], remaining: 0 });
    expect(c.staleEnquiries).toBe(0);
  });
});

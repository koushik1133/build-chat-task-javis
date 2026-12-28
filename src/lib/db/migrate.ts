import { readFileSync } from "fs";
import { createHash } from "crypto";
import { join } from "path";
import { query } from "@/lib/dsql";
import { applyStatements, lockPublicAccess, type UpgradeRun } from "../../../scripts/upgrade-rules.mjs";

/**
 * In-app schema migrations (the same statements and hashes as scripts/run-migrations.mjs).
 *
 * Why this exists: the production database (Aurora DSQL) must carry every table the app
 * reads. On a hosted deployment there is often no shell with AWS credentials, so the app
 * can apply its own pending statements, a bounded batch at a time, through a protected
 * endpoint (/api/admin/migrate) or the worker tick (AUTO_MIGRATE=1).
 *
 * Statements run one at a time (DSQL allows one DDL per transaction); progress is recorded
 * per statement hash in `schema_migrations`, so every call resumes where the last stopped.
 */

/** A plain Postgres takes the statements as they are: one on this machine, or a hosted one set with DATABASE_URL. */
const isPlainPostgres = () => {
  if (process.env.DATABASE_URL?.trim()) return true; // the same choice as in lib/dsql.ts
  const h = process.env.DSQL_ENDPOINT;
  return h === "localhost" || h === "127.0.0.1";
};

/** Normalise whitespace so cosmetic edits don't re-run a statement (matches the CLI runner). */
const normalise = (stmt: string) => stmt.replace(/\s+/g, " ").trim();
export const hashStatement = (stmt: string) => createHash("sha256").update(normalise(stmt)).digest("hex");

/** Split the migration file exactly like the CLI runner does. */
export function splitStatements(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface StatementEntry {
  sql: string;
  /** From the original base schema (aws/schema.sql). */
  base: boolean;
}

let cachedEntries: StatementEntry[] | null = null;
export function loadStatementEntries(): StatementEntry[] {
  if (cachedEntries) return cachedEntries;
  const read = (f: string) => splitStatements(readFileSync(join(process.cwd(), "aws", f), "utf8"));
  cachedEntries = [...read("schema.sql").map((sql) => ({ sql, base: true })), ...read("migrations.sql").map((sql) => ({ sql, base: false }))];
  return cachedEntries;
}

let cached: string[] | null = null;
export function loadStatements(): string[] {
  if (cached) return cached;
  cached = loadStatementEntries().map((e) => e.sql);
  return cached;
}

async function ensureTable(): Promise<void> {
  await query("CREATE TABLE IF NOT EXISTS schema_migrations (hash TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())");
}

async function appliedHashes(): Promise<Set<string>> {
  const rows = await query<{ hash: string }>("SELECT hash FROM schema_migrations");
  return new Set(rows.map((r) => r.hash));
}

export interface MigrationStatus {
  total: number;
  applied: number;
  pending: number;
}

export async function migrationStatus(): Promise<MigrationStatus> {
  const statements = loadStatements();
  await ensureTable();
  const done = await appliedHashes();
  const pending = statements.filter((s) => !done.has(hashStatement(s))).length;
  return { total: statements.length, applied: statements.length - pending, pending };
}

/** How many failures one call reports. All other statements are still tried. */
const REPORTED_FAILURES = 20;

/**
 * Apply pending statements until the time budget runs out. Safe to call repeatedly and while another run is going.
 * The work, its order and what counts as applied are in `applyStatements`, shared with the CLI runner.
 */
export async function runPendingMigrations(opts: { budgetMs?: number } = {}): Promise<UpgradeRun> {
  const deadline = Date.now() + Math.max(2000, opts.budgetMs ?? 40_000);
  // On Supabase: closed before the first table is made, and any left open closed again at the end.
  const lock = () => (isPlainPostgres() ? lockPublicAccess((sql, params) => query(sql, params)) : null);
  await lock();
  await ensureTable();
  const { tableExists } = await import("@/lib/table-exists");
  const run = await applyStatements({
    entries: loadStatementEntries(),
    hashOf: hashStatement,
    query: (sql, params) => query(sql, params),
    local: isPlainPostgres(),
    tableExists: (t) => tableExists(t).catch(() => false),
    deadline,
  });
  if (run.applied) await lock();
  return { ...run, failed: run.failed.slice(0, REPORTED_FAILURES) };
}

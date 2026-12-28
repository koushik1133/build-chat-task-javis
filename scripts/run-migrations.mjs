#!/usr/bin/env node
/**
 * Database setup and upgrade: Supabase or any Postgres (DATABASE_URL), or Aurora DSQL (DSQL_ENDPOINT)
 *
 * Reads aws/schema.sql and aws/migrations.sql and runs each DDL/DML statement individually
 * (DSQL requires one DDL per transaction). The run itself, shared with the in-app endpoint, is applyStatements in
 * upgrade-rules.mjs. It can be stopped and started again at any point.
 *
 * Usage:
 *   node scripts/run-migrations.mjs             (a database on this machine)
 *   node scripts/run-migrations.mjs --remote    (any other host)
 *   node scripts/run-migrations.mjs --dry-run   (print statements without executing)
 *
 * The host it will write to is printed first; a host that is not local is written to only with --remote.
 * The settings come from the environment, else from .env.local (see db-target.mjs). On Supabase it also closes the
 * tables to the public key.
 */

import { readFileSync } from "fs";
import { createHash } from "crypto";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { databaseTarget, loadEnvFile } from "./db-target.mjs";
import { applyStatements, lockPublicAccess, statementFor } from "./upgrade-rules.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

// Where the host came from is printed with it, so a forgotten .env.local is not a surprise.
const hostFrom = loadEnvFile(join(ROOT, ".env.local"));

const isDryRun = process.argv.includes("--dry-run");
const allowRemote = process.argv.includes("--remote");

// Base schema first (original app tables; all IF NOT EXISTS), then the consolidated migrations.
const splitSql = (text) => text.replace(/--[^\n]*/g, "").split(";").map((s) => s.trim()).filter(Boolean);
const entries = [
  ...splitSql(readFileSync(join(ROOT, "aws/schema.sql"), "utf8")).map((sql) => ({ sql, base: true })),
  ...splitSql(readFileSync(join(ROOT, "aws/migrations.sql"), "utf8")).map((sql) => ({ sql, base: false })),
];

const statements = entries.map((e) => e.sql);

const db = databaseTarget();
const target = db ? `${db.host} (${db.local ? "local Postgres" : "NOT local"}, from ${hostFrom})` : "not set";

if (isDryRun) {
  console.log(`Database host: ${target}`);
  console.log(`Found ${statements.length} migration statements (DRY RUN)\n`);
  for (const stmt of statements) {
    console.log(`  [dry] ${stmt.replace(/\s+/g, " ").slice(0, 100)}`);
  }
  console.log("\nDry run complete — no statements executed.");
  process.exit(0);
}

/** Normalise whitespace so cosmetic edits don't re-run a statement. */
const normalise = (stmt) => stmt.replace(/\s+/g, " ").trim();
const hashOf = (stmt) => createHash("sha256").update(normalise(stmt)).digest("hex");

if (!db) {
  console.error("✗ No database is set: add DATABASE_URL or DSQL_ENDPOINT (environment or .env.local)");
  process.exit(1);
}

console.log(`Database host to be written: ${target}`);
if (!db.local && !allowRemote) {
  console.error("✗ That is not a local database, so nothing was changed. To write to it, run again with --remote");
  console.error("  (npm run migrate -- --remote, or node scripts/run-migrations.mjs --remote).");
  process.exit(1);
}

const { default: pg } = await import("pg");

let client = null;
async function connect() {
  const c = new pg.Client(await db.config());
  // The server closing the connection must not end the program: the next statement opens a new one.
  const gone = () => {
    if (client === c) client = null;
  };
  c.on("error", gone);
  c.on("end", gone);
  await c.connect();
  return c;
}

async function query(sql, params = []) {
  client ??= await connect();
  return (await client.query(sql, params)).rows;
}

// Before anything is made, so that no table is ever open to the public key, not even for a moment.
if (db.plain) await lockPublicAccess(query);
await query(
  "CREATE TABLE IF NOT EXISTS schema_migrations (hash TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())"
);
console.log(`Connected to ${db.kind}: ${db.host}\n`);
console.log(`Found ${statements.length} migration statements\n`);

const mark = { applied: "✓", skipped: "⟳", failed: "✗" };
let run;
let open = null;
try {
  run = await applyStatements({
    entries,
    hashOf,
    query,
    local: db.plain,
    tableExists: async (t) => Boolean((await query("SELECT to_regclass($1) IS NOT NULL AS ok", [t]))[0]?.ok),
    log: (kind, sql, error) => {
      const line = `  ${mark[kind]}  ${normalise(statementFor(sql, db.plain)).slice(0, 80)}`;
      if (kind !== "failed") return console.log(line);
      console.error(line);
      console.error(`     ${error}`);
    },
  });
  if (db.plain) open = await lockPublicAccess(query);
} catch (err) {
  console.error(`\n✗ Stopped: ${err?.message ?? err}`);
  console.error("  What was done so far is recorded. Run the same command again to carry on.");
  process.exit(1);
}
await client?.end();

console.log(`\nDone — ${run.applied} applied, ${run.total - run.remaining - run.applied} already up-to-date, ${run.failed.length} failed`);
if (open === 0) console.log("Every table is closed to the public Supabase key.");
if (open) console.error(`✗ ${open} tables can still be reached with the public Supabase key.`);
if (run.building) console.log(`The database is still building ${run.building} indexes. Run the same command again later to check them.`);
if (run.failed.length > 0 || run.remaining > 0 || open) process.exit(1);

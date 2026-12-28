#!/usr/bin/env node
/**
 * Javis — Aurora DSQL migration runner
 *
 * Reads aws/schema.sql and aws/migrations.sql and runs each DDL/DML statement individually
 * (DSQL requires one DDL per transaction). The run itself, shared with the in-app endpoint, is applyStatements in
 * upgrade-rules.mjs. It can be stopped and started again at any point.
 *
 * Usage:
 *   node scripts/run-migrations.mjs             (local Postgres: DSQL_ENDPOINT=localhost or 127.0.0.1)
 *   node scripts/run-migrations.mjs --remote    (any other host: Aurora DSQL)
 *   node scripts/run-migrations.mjs --dry-run   (print statements without executing)
 *
 * The host it will write to is printed first; a host that is not local is written to only with --remote.
 * DSQL_ENDPOINT comes from the environment, else from .env.local.
 */

import { readFileSync, existsSync } from "fs";
import { createHash } from "crypto";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { applyStatements, statementFor } from "./upgrade-rules.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

// Where the host came from is printed with it, so a forgotten .env.local is not a surprise.
const hostFrom = process.env.DSQL_ENDPOINT ? "the environment" : ".env.local";

// Load .env.local
const envFile = join(ROOT, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!process.env[key]) process.env[key] = val;
  }
}

const isDryRun = process.argv.includes("--dry-run");
const allowRemote = process.argv.includes("--remote");

// Base schema first (original app tables; all IF NOT EXISTS), then the consolidated migrations.
const splitSql = (text) => text.replace(/--[^\n]*/g, "").split(";").map((s) => s.trim()).filter(Boolean);
const entries = [
  ...splitSql(readFileSync(join(ROOT, "aws/schema.sql"), "utf8")).map((sql) => ({ sql, base: true })),
  ...splitSql(readFileSync(join(ROOT, "aws/migrations.sql"), "utf8")).map((sql) => ({ sql, base: false })),
];

const statements = entries.map((e) => e.sql);

const DSQL_ENDPOINT = process.env.DSQL_ENDPOINT;
const AWS_REGION    = process.env.AWS_REGION ?? "us-east-2";
const isLocal = DSQL_ENDPOINT === "localhost" || DSQL_ENDPOINT === "127.0.0.1";
const target = DSQL_ENDPOINT ? `${DSQL_ENDPOINT} (${isLocal ? "local Postgres" : "NOT local"}, from ${hostFrom})` : "not set";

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

if (!DSQL_ENDPOINT) {
  console.error("✗ DSQL_ENDPOINT is not set (environment or .env.local)");
  process.exit(1);
}

console.log(`Database host to be written: ${target}`);
if (!isLocal && !allowRemote) {
  console.error("✗ That is not a local database, so nothing was changed. To write to it, run again with --remote");
  console.error("  (npm run migrate -- --remote, or node scripts/run-migrations.mjs --remote).");
  process.exit(1);
}

// Dynamically import pg and DSQL auth connector
const { default: pg } = await import("pg");

let client = null;
async function connect() {
  let config;
  if (isLocal) {
    config = {
      host:     DSQL_ENDPOINT,
      user:     process.env.DB_USER || "postgres",
      password: process.env.DB_PASSWORD || "",
      database: process.env.DB_NAME || "postgres",
      port:     5432,
    };
  } else {
    const { DsqlSigner } = await import("@aws-sdk/dsql-signer").catch(() => {
      return import("@aws/aurora-dsql-node-postgres-connector");
    });
    // A sign-in token is short-lived, so every connection asks for its own.
    const token = await new DsqlSigner({ hostname: DSQL_ENDPOINT, region: AWS_REGION }).getDbConnectAdminAuthToken();
    config = {
      host:     DSQL_ENDPOINT,
      user:     "admin",
      password: token,
      database: "postgres",
      port:     5432,
      ssl:      { rejectUnauthorized: false },
      keepAlive: true,
      connectionTimeoutMillis: 20_000,
    };
  }
  const c = new pg.Client(config);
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

await query(
  "CREATE TABLE IF NOT EXISTS schema_migrations (hash TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())"
);
console.log(`Connected to DSQL: ${DSQL_ENDPOINT}\n`);
console.log(`Found ${statements.length} migration statements\n`);

const mark = { applied: "✓", skipped: "⟳", failed: "✗" };
let run;
try {
  run = await applyStatements({
    entries,
    hashOf,
    query,
    local: isLocal,
    tableExists: async (t) => Boolean((await query("SELECT to_regclass($1) IS NOT NULL AS ok", [t]))[0]?.ok),
    log: (kind, sql, error) => {
      const line = `  ${mark[kind]}  ${normalise(statementFor(sql, isLocal)).slice(0, 80)}`;
      if (kind !== "failed") return console.log(line);
      console.error(line);
      console.error(`     ${error}`);
    },
  });
} catch (err) {
  console.error(`\n✗ Stopped: ${err?.message ?? err}`);
  console.error("  What was done so far is recorded. Run the same command again to carry on.");
  process.exit(1);
}
await client?.end();

console.log(`\nDone — ${run.applied} applied, ${run.total - run.remaining - run.applied} already up-to-date, ${run.failed.length} failed`);
if (run.building) console.log(`The database is still building ${run.building} indexes. Run the same command again later to check them.`);
if (run.failed.length > 0 || run.remaining > 0) process.exit(1);

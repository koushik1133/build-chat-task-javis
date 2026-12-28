#!/usr/bin/env node
/**
 * Compare a database with what the code needs, from aws/schema.sql and aws/migrations.sql.
 *
 *   node scripts/check-database.mjs            read only: lists missing tables, columns and indexes
 *   node scripts/check-database.mjs --apply    also creates exactly what is missing, one statement at a time
 *
 * It looks at what is really there, not at the record of what was run, so it also finds changes that were
 * recorded as applied and never took. The result is written to database-report.txt (names only, no data).
 * Connection settings are the same as scripts/run-migrations.mjs: the environment, else .env.local.
 */

import { existsSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { statementFor } from "./upgrade-rules.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const apply = process.argv.includes("--apply");

const envFile = join(ROOT, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const t = line.trim();
    const eq = t.indexOf("=");
    if (!t || t.startsWith("#") || eq === -1) continue;
    const key = t.slice(0, eq).trim();
    const val = t.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
    if (!process.env[key]) process.env[key] = val;
  }
}

/* ── what the code needs ─────────────────────────────────────────────────── */

const splitSql = (text) => text.replace(/--[^\n]*/g, "").split(";").map((s) => s.trim()).filter(Boolean);
const statements = ["aws/schema.sql", "aws/migrations.sql"].flatMap((f) => splitSql(readFileSync(join(ROOT, f), "utf8")));

/** Split on commas that are not inside brackets or quotes. */
function topLevel(body) {
  const out = [];
  let depth = 0;
  let quoted = false;
  let part = "";
  for (const ch of body) {
    if (ch === "'") quoted = !quoted;
    else if (!quoted && ch === "(") depth++;
    else if (!quoted && ch === ")") depth--;
    if (ch === "," && depth === 0 && !quoted) {
      out.push(part.trim());
      part = "";
    } else part += ch;
  }
  if (part.trim()) out.push(part.trim());
  return out;
}

const name = (raw) => raw.replace(/"/g, "").replace(/^public\./i, "").toLowerCase();
const tables = new Map(); // table -> { create, columns: Map(column -> statement that adds it) }
const indexes = new Map(); // index -> { table, create }

for (const sql of statements) {
  let m = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)\s*\(([\s\S]*)\)[^)]*$/i.exec(sql);
  if (m) {
    const table = name(m[1]);
    const entry = tables.get(table) ?? { create: sql, columns: new Map() };
    for (const part of topLevel(m[2])) {
      if (/^(PRIMARY\s+KEY|UNIQUE|CHECK|CONSTRAINT|FOREIGN\s+KEY)\b/i.test(part)) continue;
      const col = /^([\w"]+)\s+([A-Za-z]+(?:\s+PRECISION)?(?:\s*\([\d, ]+\))?)/.exec(part);
      if (col && !entry.columns.has(name(col[1]))) {
        entry.columns.set(name(col[1]), `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${name(col[1])} ${col[2]}`);
      }
    }
    tables.set(table, entry);
    continue;
  }
  m = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\w."]+)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w"]+)/i.exec(sql);
  if (m) {
    const entry = tables.get(name(m[1])) ?? { create: null, columns: new Map() };
    entry.columns.set(name(m[2]), sql);
    tables.set(name(m[1]), entry);
    continue;
  }
  m = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:ASYNC\s+)?IF\s+NOT\s+EXISTS\s+([\w"]+)\s+ON\s+([\w."]+)/i.exec(sql);
  if (m) {
    indexes.set(name(m[1]), { table: name(m[2]), create: sql });
    continue;
  }
  m = /^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?([\w."]+)/i.exec(sql);
  if (m) indexes.delete(name(m[1]));
}

/* ── what the database has ───────────────────────────────────────────────── */

const endpoint = process.env.DSQL_ENDPOINT;
if (!endpoint) {
  console.error("DSQL_ENDPOINT is not set (environment or .env.local)");
  process.exit(1);
}
const isLocal = endpoint === "localhost" || endpoint === "127.0.0.1";

const { default: pg } = await import("pg");
let config;
if (isLocal) {
  config = { host: endpoint, user: process.env.DB_USER || "postgres", password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME || "postgres", port: 5432 };
} else {
  const { DsqlSigner } = await import("@aws-sdk/dsql-signer");
  const token = await new DsqlSigner({ hostname: endpoint, region: process.env.AWS_REGION ?? "us-east-2" }).getDbConnectAdminAuthToken();
  config = { host: endpoint, user: "admin", password: token, database: "postgres", port: 5432, ssl: { rejectUnauthorized: false } };
}
const client = new pg.Client(config);
await client.connect();

async function compare() {
  const cols = await client.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'");
  const have = new Map();
  for (const r of cols.rows) {
    if (!have.has(r.table_name)) have.set(r.table_name, new Set());
    have.get(r.table_name).add(r.column_name);
  }
  const haveIndexes = new Set((await client.query("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")).rows.map((r) => r.indexname));

  // An index can be listed and still not work: it is being built, or its build failed.
  const unusable = new Set(
    (
      await client
        .query("SELECT c.relname AS name FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid")
        .catch(() => ({ rows: [] }))
    ).rows.map((r) => r.name)
  );

  const missing = { tables: [], columns: [], indexes: [], unusable: [], fix: [] };
  for (const [table, want] of tables) {
    const got = have.get(table);
    if (!got) {
      if (!want.create) continue; // an ALTER for a table this schema never creates
      missing.tables.push(table);
      missing.fix.push(want.create);
      // Columns added later than the CREATE are not in it.
      for (const sql of want.columns.values()) if (/ADD\s+COLUMN/i.test(sql)) missing.fix.push(sql);
      continue;
    }
    for (const [column, sql] of want.columns) {
      if (got.has(column)) continue;
      missing.columns.push(`${table}.${column}`);
      missing.fix.push(sql);
    }
  }
  for (const [index, want] of indexes) {
    if (unusable.has(index)) missing.unusable.push(`${index} on ${want.table}`);
    if (haveIndexes.has(index) || !tables.has(want.table)) continue;
    missing.indexes.push(`${index} on ${want.table}`);
    missing.fix.push(want.create);
  }
  return missing;
}

let missing = await compare();
const failures = [];

if (apply && missing.fix.length) {
  console.log(`Creating what is missing (${missing.fix.length} statements)…`);
  for (const raw of missing.fix) {
    const sql = statementFor(raw, isLocal);
    try {
      await client.query(sql);
    } catch (err) {
      if (!String(err?.message).includes("already exists")) failures.push(`${sql.replace(/\s+/g, " ").slice(0, 90)} -> ${err.message}`);
    }
  }
  // DSQL builds indexes in the background, so one just asked for may take a minute to appear.
  missing = await compare();
}
await client.end();

const complete = missing.fix.length === 0 && missing.unusable.length === 0;
const list = (title, items) => `${title}: ${items.length}${items.length ? `\n  ${items.join("\n  ")}` : ""}`;
const report = [
  `Database check (${isLocal ? "local Postgres" : "Aurora DSQL"})${apply ? " after --apply" : ""}`,
  `Expected: ${tables.size} tables, ${indexes.size} named indexes`,
  list("Missing tables", missing.tables),
  list("Missing columns", missing.columns),
  list("Missing indexes", missing.indexes),
  ...(missing.unusable.length ? [list("Indexes still being built, or whose build failed (check again in a few minutes)", missing.unusable)] : []),
  ...(failures.length ? [list("Statements that failed", failures)] : []),
  complete ? "The database has everything the code needs." : "Something is missing.",
].join("\n");

console.log(report);
writeFileSync(join(ROOT, "database-report.txt"), report + "\n");
process.exit(complete ? 0 : 2);

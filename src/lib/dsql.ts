/**
 * Aurora DSQL client — serverless, PostgreSQL-compatible distributed SQL.
 *
 * Data model:
 *   chats            — chat metadata (title, timestamps)
 *   tasks            — extracted action items, linked to chats
 *   files            — RAG file metadata (bodies stored in Supabase Storage)
 *   sites            — AI-generated site HTML + plan
 *   site_revisions   — version history for each site
 *   site_leads       — form submissions captured from published sites
 *
 * IAM auth is handled automatically by AuroraDSQLPool via the official
 * AWS Aurora DSQL Node.js connector (@aws/aurora-dsql-node-postgres-connector).
 * Tokens are refreshed transparently before each connection checkout.
 *
 * DSQL constraints observed throughout:
 *   - No foreign key constraints → application-layer referential integrity
 *   - JSON stored as TEXT → JSON.stringify / JSON.parse in application code
 *   - CREATE INDEX ASYNC only (schema migration)
 *   - One DDL statement per transaction
 */

import { Pool, types } from "pg";
import { AuroraDSQLPool } from "@aws/aurora-dsql-node-postgres-connector";
import type { PoolClient, QueryResultRow } from "pg";
import { hostedPgConfig } from "@/lib/pg-config";

// A DATE has no time zone. The driver's default reads it as midnight where the server happens to run, which is the day
// before in UTC for every zone east of it; midnight UTC is the same calendar day everywhere.
types.setTypeParser(types.builtins.DATE, (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00.000Z`) : v));

let _pool: Pool | AuroraDSQLPool | null = null;

function getPool(): Pool | AuroraDSQLPool {
  if (_pool) return _pool;

  const hosted = hostedPgConfig();
  if (hosted) {
    _pool = new Pool({ ...hosted, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
    return listen(_pool);
  }

  const host = process.env.DSQL_ENDPOINT;
  if (!host) {
    throw new Error("No database is set. Add DATABASE_URL (Supabase or any Postgres) or DSQL_ENDPOINT (Aurora DSQL).");
  }

  if (host === "localhost" || host === "127.0.0.1") {
    _pool = new Pool({
      host,
      port: 5432,
      database: process.env.DB_NAME || "postgres",
      user: process.env.DB_USER || "postgres",
      password: process.env.DB_PASSWORD || "",
      max: 10,
      idleTimeoutMillis: 30_000,
    });
  } else {
    _pool = new AuroraDSQLPool({
      host,
      database: "postgres",
      max: 10,
      idleTimeoutMillis: 30_000,
      ssl: { rejectUnauthorized: false },
    });
  }

  return listen(_pool);
}

/** The server may close an idle connection; without a listener that would stop the whole process. */
function listen<P extends Pool | AuroraDSQLPool>(pool: P): P {
  pool.on("error", (err: Error) => console.error("[database] idle connection closed:", err.message));
  return pool;
}


// ─── Errors & retry ───────────────────────────────────────────────────────────

/** Thrown when a database query fails. Wraps the underlying pg error. */
export class DbError extends Error {
  readonly code: string | undefined;
  readonly cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.name = "DbError";
    this.cause = cause;
    this.code =
      cause && typeof cause === "object" && "code" in cause
        ? String((cause as { code: unknown }).code)
        : undefined;
  }
}

export function isDbError(e: unknown): e is DbError {
  return e instanceof DbError || (e instanceof Error && e.name === "DbError");
}

/**
 * Postgres 42703 (undefined_column): the query named a column the deployed
 * schema does not have yet. Callers use it to fall back to a pre-migration
 * statement without swallowing unrelated failures.
 */
export function isUndefinedColumn(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  const cause = "cause" in err ? (err as { cause?: { code?: unknown } }).cause : null;
  const message = err instanceof Error ? err.message : "";
  return code === "42703" || String(cause?.code ?? "") === "42703" || /column .* does not exist/i.test(message);
}

/**
 * True for DSQL optimistic-concurrency conflicts (retryable): SQLSTATE 40001
 * (serialization_failure), DSQL's OC000 (data conflict) and OC001 (schema
 * changed under the transaction), or a "serialization" message.
 */
export function isConcurrencyConflict(e: unknown): boolean {
  const err = isDbError(e) ? e.cause : e;
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code: unknown }).code) : "";
  const msg = "message" in err ? String((err as { message: unknown }).message) : "";
  return (
    code === "40001" ||
    code === "OC000" ||
    code === "OC001" ||
    /\bOC00[01]\b/.test(msg) ||
    msg.toLowerCase().includes("serialization")
  );
}

/** Backoff for retry `attempt` (0-based): exponential from 50 ms, capped at 1 s, with up to 50% jitter. */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(1000, 50 * 2 ** attempt);
  return Math.floor(base / 2 + random() * (base / 2));
}

/** Retry `fn` on DSQL optimistic-concurrency conflicts with capped, jittered backoff. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!isConcurrencyConflict(e) || i === attempts - 1) throw e;
      await new Promise((r) => setTimeout(r, retryDelayMs(i)));
    }
  }
  throw lastErr;
}

/** Postgres text cannot hold the null character, and refuses the whole statement when one is pasted or sent along. */
const withoutNull = (v: unknown): unknown => (typeof v === "string" ? (v.includes("\0") ? v.replaceAll("\0", "") : v) : Array.isArray(v) ? v.map(withoutNull) : v);

/** Run a parameterised query and return all rows. Throws DbError on failure. */
export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  values: unknown[] = []
): Promise<T[]> {
  try {
    const pool = getPool();
    const result = await pool.query<T>(sql, values.map(withoutNull));
    return result.rows;
  } catch (err) {
    // Never the values: they hold customers' details, and logs are kept elsewhere.
    console.error("[DSQL Query Error]", sql, `(${values.length} values)`, err instanceof Error ? err.message : err);
    throw new DbError(err instanceof Error ? err.message : String(err), err);
  }
}

/** Run a parameterised query and return the first row (or null). */
export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  values: unknown[] = []
): Promise<T | null> {
  const rows = await query<T>(sql, values);
  return rows[0] ?? null;
}

/** Run multiple statements inside one transaction. */
export async function transaction(
  fn: (client: PoolClient) => Promise<void>
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await fn(client);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

// ─── Type helpers ─────────────────────────────────────────────────────────────

export type DbChat = {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
};

export type DbTask = {
  id: string;
  user_id: string;
  chat_id: string | null;
  title: string;
  done: boolean;
  created_at: string;
};

export type DbFile = {
  id: string;
  user_id: string;
  name: string;
  mime: string | null;
  size_bytes: number | null;
  storage_path: string | null;
  chunk_count: number;
  created_at: string;
};

export type DbSite = {
  id: string;
  user_id: string;
  title: string;
  persona: string | null;
  plan: string | null;
  html: string;
  created_at: string;
  updated_at: string;
};

export type DbSiteRevision = {
  id: string;
  site_id: string;
  user_id: string;
  source: string;
  prompt: string | null;
  html: string;
  created_at: string;
};

export type DbSiteLead = {
  id: string;
  site_id: string;
  data: string;
  created_at: string;
};

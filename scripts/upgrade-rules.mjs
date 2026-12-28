/**
 * What both migration runners (scripts/run-migrations.mjs and src/lib/db/migrate.ts) change about a statement before
 * sending it to a hosted database (Aurora DSQL), which refuses some things a plain Postgres takes. Statements are
 * still recorded under the hash of their text in the file. `applyStatements` is the run itself, shared by both.
 */

const ADD_COLUMN = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?[\w."]+\s+ADD\s+COLUMN\b/i;
const INDEX_NAME = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:ASYNC\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?(?!(?:ON|ASYNC)\b)([a-z_][a-z0-9_]*)"?\s+ON\b/i;

/** A column added to a table that exists takes a name and a type only: no default, not "required". */
export function plainAddColumn(sql) {
  if (!ADD_COLUMN.test(sql)) return sql;
  return sql.replace(/\s+DEFAULT\s+(?:'(?:[^']|'')*'(?:::\w+)?|\w+\([^()]*\)|[^\s,]+)/gi, "").replace(/\s+NOT\s+NULL\b/gi, "");
}

const CREATE_INDEX = /^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i;

/** An index names its columns only: "ascending" and "descending" are refused. It can be read in either direction. */
export function plainIndex(sql) {
  return CREATE_INDEX.test(sql) ? sql.replace(/\s+(?:ASC|DESC)\b(?=\s*(?:,|\)|NULLS\b))/gi, "") : sql;
}

/** A statement the way it is sent: a hosted database gets the plain forms, a local Postgres has no ASYNC. */
export function statementFor(sql, local) {
  return local ? sql.replace(/^(CREATE\s+(?:UNIQUE\s+)?INDEX)\s+ASYNC\b/i, "$1") : plainIndex(plainAddColumn(sql));
}

/**
 * Which statements (by position) a later one replaces, so they are recorded without running:
 * an index that is dropped again, and a plain index that is created again the way the database accepts.
 */
export function supersededStatements(statements) {
  const out = new Set();
  const dropped = new Set();
  const async = new Set();
  for (let i = statements.length - 1; i >= 0; i--) {
    const sql = statements[i].trim();
    const drop = /^DROP\s+INDEX\s+(?:ASYNC\s+)?(?:IF\s+EXISTS\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?/i.exec(sql);
    if (drop) {
      dropped.add(drop[1].toLowerCase());
      continue;
    }
    const name = INDEX_NAME.exec(sql)?.[1]?.toLowerCase();
    if (!name) continue;
    const isAsync = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+ASYNC\b/i.test(sql);
    if (dropped.has(name) || (!isAsync && async.has(name))) out.add(i);
    if (isAsync) async.add(name);
  }
  return out;
}

/** "Already exists" means the change is there. "Does not exist" only does when something was being dropped. */
export function countsAsApplied(sql, error) {
  return /already exists/i.test(error) || (/^DROP\b/i.test(sql.trim()) && /does not exist/i.test(error));
}

/** Order of work: tables, columns, data, then what keeps rows unique (and drops), then the indexes that only add speed. */
function phaseOf(sql) {
  if (/^CREATE\s+TABLE\b/i.test(sql)) return 0;
  if (/^ALTER\s+TABLE\b/i.test(sql)) return 1;
  if (/^(?:CREATE\s+UNIQUE\s+INDEX|DROP\s+INDEX)\b/i.test(sql)) return 3;
  return CREATE_INDEX.test(sql) ? 4 : 2;
}

/** `UPDATE ... WHERE id IN (SELECT ... LIMIT n)` changes n rows at most, so it is repeated until fewer are left. */
export function batchLimit(sql) {
  const m = /^UPDATE\b[\s\S]*\bLIMIT\s+(\d+)\s*\)$/i.exec(sql.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Filling in website enquiries runs on every upgrade, not once: the version of the app before this one keeps saving
 * them without an owner until the new one is live.
 */
const runsEveryTime = (sql) => /^UPDATE\s+site_leads\b/i.test(sql) && batchLimit(sql) !== null;

const errorCode = (err) => String(err?.code ?? err?.cause?.code ?? "");
const errorText = (err) => [err?.message ?? String(err), err?.cause?.message].filter((t, i, all) => t && all.indexOf(t) === i).join(" ");

/** The connection closed (a hosted database ends each one after an hour), so nothing is known about the last statement. */
export function connectionLost(err) {
  return (
    /^(?:08\w{3}|57P0[123]|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT)$/.test(errorCode(err)) ||
    /connection terminated|connection error and is not queryable|client was closed|connection timeout|timeout exceeded when trying to connect/i.test(errorText(err))
  );
}

/** Someone else changed the same rows or tables at the same moment: nothing was done, and trying again works. */
const conflicted = (err) => /^(?:40001|OC00[01])$/.test(errorCode(err)) || /\bOC00[01]\b/.test(errorText(err));

/** Table and columns of an index, from a CREATE INDEX statement or from what the database says about an index. */
export function indexTarget(sql) {
  const m = /\bON\s+(?:ONLY\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s*(?:USING\s+\w+\s*)?\(([^()]*)\)/i.exec(sql);
  if (!m) return null;
  const columns = m[2].split(",").map((c) => c.trim().split(/\s+/)[0].replace(/"/g, "").toLowerCase());
  return `${m[1].toLowerCase()}(${columns.join(",")})`;
}

const ACTIVE_JOB = /^(?:submitted|processing|running|pending)$/;
const FAILED_JOB = /^(?:failed|cancell?ed)$/;
const MAX_TRIES = 5;

/**
 * Bring a database up to date. Resumable: a statement is recorded in schema_migrations only when its change is there.
 *
 * A hosted database builds an index in the background. All builds are asked for first and checked together at the end,
 * against the database's own list of indexes; one that is still building stays unrecorded, and the next run checks it.
 * Nothing is ever dropped to repair a failed build: it is reported, with what to do.
 *
 *   local               a plain Postgres (on this machine or hosted), not Aurora DSQL
 *   query(sql, params)  returns rows, and opens a new connection after one was lost
 *   deadline            stop starting work at this time (ms since 1970)
 *   stallMs             give up waiting when no build has finished for this long
 */
export async function applyStatements({ entries, hashOf, query, local, tableExists, deadline = Infinity, stallMs = 15 * 60_000, pollMs = 1500, log = () => {} }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const statements = entries.map((e) => e.sql);
  const hashes = statements.map(hashOf);

  /** Run one statement, again after a conflict or a lost connection. `once` is for the few that are not repeatable. */
  const send = async (sql, params = [], once = false) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await query(sql, params);
      } catch (err) {
        const lost = connectionLost(err);
        if ((lost && !once) || conflicted(err)) {
          if (attempt < MAX_TRIES) {
            await sleep(lost ? 500 * 2 ** (attempt - 1) : 50 * 2 ** attempt * (0.5 + Math.random() / 2));
            continue;
          }
          if (lost) throw Object.assign(new Error(`The connection to the database was lost: ${errorText(err)}`, { cause: err }), { stop: true });
        }
        throw err;
      }
    }
  };

  const done = new Set((await send("SELECT hash FROM schema_migrations")).map((r) => r.hash));
  const out = { applied: 0, skipped: 0, failed: [], building: 0, remaining: 0, total: statements.length, budgetExhausted: false };

  const record = async (indices, kind) => {
    const fresh = [...new Set(indices.map((i) => hashes[i]))].filter((h) => !done.has(h));
    for (let at = 0; at < fresh.length; at += 500) {
      const part = fresh.slice(at, at + 500);
      await send(`INSERT INTO schema_migrations (hash) VALUES ${part.map((_, n) => `($${n + 1})`).join(", ")} ON CONFLICT DO NOTHING`, part);
      for (const h of part) done.add(h);
    }
    for (const i of indices) {
      out[kind]++;
      log(kind, statements[i]);
    }
  };
  const fail = (i, error) => {
    out.failed.push({ statement: statementFor(statements[i], local).replace(/\s+/g, " ").slice(0, 90), error: error.slice(0, 500) });
    log("failed", statements[i], error);
  };

  /** Read something that a restricted role may not see: null then. A connection problem is not that, and is passed on. */
  const readOrNull = async (sql) => {
    try {
      return await send(sql);
    } catch (err) {
      if (err?.stop || conflicted(err)) throw err;
      return null;
    }
  };
  /** Every index there is: name -> { valid, target }. Null when the database does not list them (each table has one). */
  const readIndexes = async () => {
    const rows = await readOrNull(
      `SELECT c.relname AS name, i.indisvalid AS valid, x.indexdef AS def
         FROM pg_catalog.pg_index i
         JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
         JOIN pg_catalog.pg_indexes x ON x.indexname = c.relname AND x.schemaname = 'public'`
    );
    if (!rows?.length) return null;
    return new Map(rows.map((r) => [String(r.name), { valid: r.valid === true || r.valid === "t", target: indexTarget(String(r.def ?? "")) }]));
  };
  const readJobs = async () =>
    (await readOrNull("SELECT job_id, status, details, object_name FROM sys.jobs")) ?? (await readOrNull("SELECT job_id, status, details FROM sys.jobs"));

  const nameOf = (i) => INDEX_NAME.exec(statements[i])?.[1]?.toLowerCase() ?? null;
  /** The index a statement asks for. The base schema leaves its indexes unnamed: those are known by their columns. */
  const findIndex = (i, list) => {
    const name = nameOf(i);
    if (name) return list.get(name) ?? null;
    const target = indexTarget(statements[i]);
    const same = [...list.values()].filter((x) => x.target === target);
    return same.find((x) => x.valid) ?? same[0] ?? null;
  };

  // Without a list of indexes, an unnamed one on a table that was there before this run is taken to exist, so that
  // it is not made twice. This has to be settled before any table is created.
  const replaced = supersededStatements(statements);
  let indexes = await readIndexes();
  const listed = indexes !== null;
  const notNeeded = [];
  for (let i = 0; i < statements.length; i++) {
    if (done.has(hashes[i])) continue;
    if (replaced.has(i)) notNeeded.push(i);
    else if (!listed && entries[i].base && CREATE_INDEX.test(statements[i]) && !nameOf(i)) {
      if (await tableExists(indexTarget(statements[i])?.split("(")[0] ?? "")) notNeeded.push(i);
    }
  }
  await record(notNeeded, "skipped");

  const work = statements
    .map((sql, i) => ({ i, phase: phaseOf(sql) }))
    .filter(({ i }) => !done.has(hashes[i]) || runsEveryTime(statements[i]))
    .sort((a, b) => a.phase - b.phase || a.i - b.i);

  /** Builds asked for (now or in an earlier run) that are not known to be finished: position -> job id or null. */
  const building = new Map();
  const already = [];

  for (const { i } of work) {
    const raw = statements[i];
    if (done.has(hashes[i]) && !runsEveryTime(raw)) continue; // the same text twice in the files
    const isIndex = CREATE_INDEX.test(raw);
    if (isIndex && listed) {
      const have = findIndex(i, indexes);
      if (have?.valid) {
        already.push(i);
        continue;
      }
      if (have && !local) {
        building.set(i, null);
        continue;
      }
    }
    if (Date.now() > deadline) {
      out.budgetExhausted = true;
      break;
    }
    const sql = statementFor(raw, local);
    try {
      const limit = batchLimit(raw);
      if (limit) {
        let changed = limit;
        for (let round = 0; changed >= limit; round++) {
          if (round >= 10_000) throw new Error("it keeps finding rows to change, so it was stopped");
          if (round && Date.now() > deadline) break;
          changed = (await send(`${sql} RETURNING 1 AS changed`)).length;
        }
        if (changed >= limit) {
          out.budgetExhausted = true;
          break;
        }
        if (!done.has(hashes[i])) await record([i], "applied");
        continue;
      }
      const rows = await send(sql, [], isIndex && !nameOf(i));
      if (isIndex && !local) {
        building.set(i, rows[0]?.job_id ?? null);
        continue;
      }
      const drop = /^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)/i.exec(raw);
      if (drop) indexes?.delete(drop[1].toLowerCase());
      await record([i], "applied");
    } catch (err) {
      if (err?.stop) throw err;
      if (!countsAsApplied(sql, errorText(err))) fail(i, errorText(err));
      else if (isIndex && !local) building.set(i, null); // it is there, but maybe not finished
      else await record([i], "skipped");
    }
  }
  await record(already, "skipped");

  /** Sort the builds into finished, failed and still going. */
  const settle = async () => {
    // Jobs first: an index whose job had finished by then must show as valid in a list read afterwards.
    const jobs = await readJobs();
    const list = await readIndexes();
    if (listed && !list) return;
    const finished = [];
    for (const [i, jobId] of building) {
      const name = nameOf(i);
      const have = list && findIndex(i, list);
      if (have?.valid) {
        finished.push(i);
        continue;
      }
      const mine = (jobs ?? []).filter((j) => (jobId ? String(j.job_id) === String(jobId) : name && String(j.object_name ?? "").toLowerCase().split(".").pop() === name));
      const status = (j) => String(j.status ?? "").toLowerCase();
      const failure = mine.find((j) => FAILED_JOB.test(status(j)));
      if (!list) {
        // Only the job can be asked. When that is not possible either, the statement itself was accepted.
        if (failure) {
          building.delete(i);
          fail(i, `The index was not built: ${failure.details ?? "no details"}`);
        } else if (mine.some((j) => ACTIVE_JOB.test(status(j)))) continue;
        else if (!jobs || !jobId || mine.some((j) => status(j) === "completed")) finished.push(i);
        continue;
      }
      if (!jobs || mine.some((j) => ACTIVE_JOB.test(status(j)))) continue;
      if (!mine.length && (jobId || jobs.some((j) => ACTIVE_JOB.test(status(j))))) continue; // not listed yet, or one that cannot be told apart
      building.delete(i);
      const what = name ?? "without a name";
      fail(i, `The index ${what} was not built${failure?.details ? `: ${failure.details}` : ""}. ${have ? `An unusable index is left behind. Correct the data it complains about, remove it with DROP INDEX${name ? ` ${name}` : ""}, and run the upgrade again.` : "Run the upgrade again."}`);
    }
    for (const i of finished) building.delete(i);
    await record(finished, "applied");
  };

  let progress = Date.now();
  while (building.size) {
    const before = building.size;
    await settle();
    if (building.size < before) progress = Date.now();
    if (!building.size) break;
    if (Date.now() + pollMs > deadline || Date.now() - progress > stallMs) {
      out.budgetExhausted = true;
      break;
    }
    await sleep(pollMs);
  }

  out.building = building.size;
  out.remaining = hashes.filter((h) => !done.has(h)).length;
  return out;
}

/** The two roles Supabase gives to anyone holding the public key. Other databases do not have them. */
const PUBLIC_ROLES = ["anon", "authenticated"];

/**
 * Keep the app's tables out of reach of Supabase's public web API. The app itself connects as the owner, so it is not
 * affected; without this, every table could be read and changed with the key that is in the browser. Run it before the
 * tables are made (new ones then start closed) and again after. Returns how many tables are still open: 0 is the goal,
 * and null means the database has no such roles.
 */
export async function lockPublicAccess(query) {
  const roles = (await query("SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ANY($1)", [PUBLIC_ROLES])).map((r) => r.rolname);
  if (!roles.length) return null;
  const who = PUBLIC_ROLES.filter((r) => roles.includes(r)).join(", ");
  for (const what of ["TABLES", "SEQUENCES", "FUNCTIONS"]) {
    await query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${what} FROM ${who}`);
    await query(`REVOKE ALL ON ALL ${what} IN SCHEMA public FROM ${who}`);
  }
  const open = "SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity ORDER BY c.relname";
  for (const t of await query(open)) await query(`ALTER TABLE public."${String(t.name).replace(/"/g, '""')}" ENABLE ROW LEVEL SECURITY`);
  const left = await query(
    `SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
        AND ((c.relkind IN ('r', 'p') AND NOT c.relrowsecurity)
          OR EXISTS (SELECT 1 FROM unnest($1::text[]) AS r(role) WHERE has_table_privilege(r.role, c.oid, 'SELECT, INSERT, UPDATE, DELETE')))`,
    [roles]
  );
  return left.length;
}

/**
 * What both migration runners (scripts/run-migrations.mjs and src/lib/db/migrate.ts) change about a statement before
 * sending it to a hosted database (Aurora DSQL), which refuses some things a plain Postgres takes. Statements are
 * still recorded under the hash of their text in the file.
 */

const ADD_COLUMN = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?[\w."]+\s+ADD\s+COLUMN\b/i;
const INDEX_NAME = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:ASYNC\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?(?!ON\b)([a-z_][a-z0-9_]*)"?\s+ON\b/i;

/** A column added to a table that exists takes a name and a type only: no default, not "required". */
export function plainAddColumn(sql) {
  if (!ADD_COLUMN.test(sql)) return sql;
  return sql.replace(/\s+DEFAULT\s+(?:'(?:[^']|'')*'(?:::\w+)?|\w+\([^()]*\)|[^\s,]+)/gi, "").replace(/\s+NOT\s+NULL\b/gi, "");
}

/**
 * Which statements (by position) a later one replaces, so a hosted database records them without running them:
 * a partial index that is dropped again, and a plain index that is created again the way the database accepts.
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
    if ((/\sWHERE\s/i.test(sql) && dropped.has(name)) || (!isAsync && async.has(name))) out.add(i);
    if (isAsync) async.add(name);
  }
  return out;
}

/** "Already exists" means the change is there. "Does not exist" only does when something was being dropped. */
export function countsAsApplied(sql, error) {
  return /already exists/i.test(error) || (/^DROP\b/i.test(sql.trim()) && /does not exist/i.test(error));
}

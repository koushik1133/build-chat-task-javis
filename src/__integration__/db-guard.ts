/**
 * Database tests only ever talk to a local Postgres, and their settings come from the shell, never from `.env.local`:
 * that file holds real credentials, which must not enter a test process. Loaded by `vitest.config.ts` before every
 * test file, so a suite that skips `setup.ts` is covered too.
 */
export function guardIntegrationDb(env: Record<string, string | undefined> = process.env): void {
  if (env.DB_INTEGRATION !== "1") return;
  // The app prefers DATABASE_URL, so a hosted one in the shell would win over the local host below.
  delete env.DATABASE_URL;
  const host = env.DSQL_ENDPOINT || "127.0.0.1";
  if (host !== "localhost" && host !== "127.0.0.1") {
    throw new Error(`Refusing to run database tests against "${host}": DSQL_ENDPOINT must be localhost or 127.0.0.1.`);
  }
  env.DSQL_ENDPOINT = host;
}

guardIntegrationDb();

/**
 * Which database a command-line script talks to. The same choice as src/lib/dsql.ts: DATABASE_URL (Supabase or any
 * Postgres) comes first, then DSQL_ENDPOINT (this machine's Postgres, or Aurora DSQL).
 */
import { existsSync, readFileSync } from "fs";

/**
 * Add the settings from an env file to `env`; what the shell already set wins. A database named in the shell is also
 * not replaced by the file's DATABASE_URL: a test run that names this machine must never reach the hosted database.
 */
export function loadEnvFile(file, env = process.env) {
  const shellNamesDatabase = Boolean(env.DATABASE_URL || env.DSQL_ENDPOINT);
  if (!existsSync(file)) return shellNamesDatabase ? "the environment" : "nowhere";
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const t = line.trim();
    const eq = t.indexOf("=");
    if (!t || t.startsWith("#") || eq === -1) continue;
    const key = t.slice(0, eq).trim();
    if (key === "DATABASE_URL" && shellNamesDatabase) continue;
    if (!env[key]) env[key] = t.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return shellNamesDatabase ? "the environment" : ".env.local";
}

const isLocalHost = (h) => h === "localhost" || h === "127.0.0.1";

/** Null when no database is set. `plain`: takes ordinary Postgres statements. `local`: runs on this machine. */
export function databaseTarget(env = process.env) {
  const raw = env.DATABASE_URL?.trim();
  if (raw) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("DATABASE_URL is not a valid address. Special characters in the password must be URL-encoded.");
    }
    const local = isLocalHost(url.hostname);
    const ca = env.DATABASE_CA_CERT?.replace(/\\n/g, "\n").trim();
    return {
      host: url.hostname,
      kind: local ? "local Postgres" : "hosted Postgres",
      plain: true,
      local,
      config: async () => ({
        host: url.hostname,
        port: Number(url.port) || 5432,
        database: decodeURIComponent(url.pathname.slice(1)) || "postgres",
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        ssl: local ? false : ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false },
        keepAlive: true,
        connectionTimeoutMillis: 20_000,
      }),
    };
  }
  const host = env.DSQL_ENDPOINT;
  if (!host) return null;
  if (isLocalHost(host)) {
    return {
      host,
      kind: "local Postgres",
      plain: true,
      local: true,
      config: async () => ({ host, user: env.DB_USER || "postgres", password: env.DB_PASSWORD || "", database: env.DB_NAME || "postgres", port: 5432 }),
    };
  }
  return {
    host,
    kind: "Aurora DSQL",
    plain: false,
    local: false,
    config: async () => {
      const { DsqlSigner } = await import("@aws-sdk/dsql-signer").catch(() => import("@aws/aurora-dsql-node-postgres-connector"));
      // A sign-in token is short-lived, so every connection asks for its own.
      const token = await new DsqlSigner({ hostname: host, region: env.AWS_REGION ?? "us-east-2" }).getDbConnectAdminAuthToken();
      return { host, user: "admin", password: token, database: "postgres", port: 5432, ssl: { rejectUnauthorized: false }, keepAlive: true, connectionTimeoutMillis: 20_000 };
    },
  };
}

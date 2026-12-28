import type { PoolConfig } from "pg";

/**
 * Settings for a hosted Postgres such as Supabase, from DATABASE_URL.
 *
 * Use the "Transaction pooler" address (port 6543) on Vercel: each server copy opens its own connections, and the
 * direct address runs out of them. The connection is always encrypted. Supabase signs its certificate itself, so the
 * server's identity is only checked when DATABASE_CA_CERT holds that certificate (Database settings, SSL).
 */
export function hostedPgConfig(env: Record<string, string | undefined> = process.env): PoolConfig | null {
  const raw = env.DATABASE_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // The address holds the password, so it is never repeated in the message.
    throw new Error("DATABASE_URL is not a valid address. Special characters in the password must be URL-encoded.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error("DATABASE_URL must start with postgresql://");
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const ca = env.DATABASE_CA_CERT?.replace(/\\n/g, "\n").trim();
  return {
    host: url.hostname,
    port: Number(url.port) || 5432,
    database: decodeURIComponent(url.pathname.slice(1)) || "postgres",
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: local ? false : ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false },
  };
}

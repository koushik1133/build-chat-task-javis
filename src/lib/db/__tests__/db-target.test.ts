import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { guardIntegrationDb } from "@/__integration__/db-guard";
import { hostedPgConfig } from "@/lib/pg-config";
import { databaseTarget, loadEnvFile } from "../../../../scripts/db-target.mjs";
import { lockPublicAccess } from "../../../../scripts/upgrade-rules.mjs";

const HOSTED = "postgresql://postgres.ref:p%40ss@pooler.example.com:6543/postgres";
const dir = mkdtempSync(join(tmpdir(), "db-target-"));
const file = join(dir, "env");
writeFileSync(file, `# note\nDATABASE_URL="${HOSTED}"\nDSQL_ENDPOINT=localhost\nDB_USER=me\n`);
afterAll(() => rmSync(dir, { recursive: true }));

type Env = Record<string, string | undefined>;

describe("which database a script talks to", () => {
  it("never swaps a database named in the shell for the hosted one in the file", () => {
    const env: Env = { DSQL_ENDPOINT: "127.0.0.1" };
    expect(loadEnvFile(file, env)).toBe("the environment");
    expect(env.DATABASE_URL).toBeUndefined();
    expect(databaseTarget(env)).toMatchObject({ host: "127.0.0.1", local: true, plain: true });
  });

  it("uses the hosted address in the file when the shell names none, and does not call it local", async () => {
    const env: Env = {};
    expect(loadEnvFile(file, env)).toBe(".env.local");
    const target = databaseTarget(env);
    expect(target).toMatchObject({ host: "pooler.example.com", local: false, plain: true });
    // The app and the scripts must reach the same database in the same way.
    expect(await target?.config()).toMatchObject(hostedPgConfig(env) ?? {});
  });

  it("treats another DSQL_ENDPOINT as Aurora DSQL, and nothing set as nothing", () => {
    expect(databaseTarget({ DSQL_ENDPOINT: "abc.dsql.us-east-1.on.aws" })).toMatchObject({ local: false, plain: false });
    expect(databaseTarget({})).toBeNull();
  });

  it("keeps database tests away from a hosted address left in the shell", () => {
    const env: Env = { DB_INTEGRATION: "1", DATABASE_URL: HOSTED };
    guardIntegrationDb(env);
    expect(env).toMatchObject({ DSQL_ENDPOINT: "127.0.0.1" });
    expect(env.DATABASE_URL).toBeUndefined();
  });
});

describe("closing the tables to the public Supabase key", () => {
  it("does nothing on a database without Supabase's roles", async () => {
    const sent: string[] = [];
    expect(await lockPublicAccess(async (sql) => (sent.push(sql), []))).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("closes new tables first, then every open one, and reports what is still open", async () => {
    const sent: string[] = [];
    const left = await lockPublicAccess(async (sql) => {
      sent.push(sql);
      if (sql.includes("pg_roles")) return [{ rolname: "authenticated" }, { rolname: "anon" }];
      if (sql.includes("has_table_privilege")) return [{ name: "x" }];
      if (sql.startsWith("SELECT")) return [{ name: 'od"d' }];
      return [];
    });
    expect(left).toBe(1);
    expect(sent[1]).toBe("ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated");
    expect(sent).toContain("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated");
    expect(sent).toContain('ALTER TABLE public."od""d" ENABLE ROW LEVEL SECURITY');
  });
});

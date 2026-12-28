import { describe, expect, it } from "vitest";
import { hostedPgConfig } from "@/lib/pg-config";

const URL_ = "postgresql://postgres.ref:p%40ss%2Fword@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require";

describe("hosted Postgres settings", () => {
  it("is off without DATABASE_URL, so the other database settings still apply", () => {
    expect(hostedPgConfig({})).toBeNull();
    expect(hostedPgConfig({ DATABASE_URL: "  " })).toBeNull();
  });

  it("reads a Supabase pooler address, with an encoded password, and always encrypts", () => {
    expect(hostedPgConfig({ DATABASE_URL: URL_ })).toEqual({
      host: "aws-0-us-east-1.pooler.supabase.com", port: 6543, database: "postgres", user: "postgres.ref", password: "p@ss/word",
      ssl: { rejectUnauthorized: false },
    });
  });

  it("checks the server's identity when its certificate is given", () => {
    expect(hostedPgConfig({ DATABASE_URL: URL_, DATABASE_CA_CERT: "A\\nB" })?.ssl).toEqual({ ca: "A\nB", rejectUnauthorized: true });
  });

  it("does not encrypt to this computer", () => {
    expect(hostedPgConfig({ DATABASE_URL: "postgres://u:p@127.0.0.1/db" })).toMatchObject({ port: 5432, database: "db", ssl: false });
  });

  it("never repeats the password in an error", () => {
    for (const bad of ["not an address secret1", "mysql://u:secret1@h/db"]) {
      expect(() => hostedPgConfig({ DATABASE_URL: bad })).toThrow(/^(?!.*secret1).*DATABASE_URL/);
    }
  });
});

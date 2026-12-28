import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { guardIntegrationDb } from "@/__integration__/db-guard";

/** Real credentials live in .env.local and the live database is one command away: neither may be reached by accident. */

// Read through a local name: these are test probes, not settings the app has to catalogue.
const shell: Record<string, string | undefined> = process.env;

describe("database test harness", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("node:fs");
    vi.resetModules();
    delete shell.HARNESS_PROBE;
  });

  async function loadHarness(host: string) {
    vi.resetModules();
    vi.stubEnv("DB_INTEGRATION", "1");
    vi.stubEnv("DSQL_ENDPOINT", host);
    // Stands in for a .env.local with secrets in it, whether or not this checkout has one.
    vi.doMock("node:fs", async () => {
      const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
      const isEnv = (p: unknown) => String(p).endsWith(".env.local");
      return {
        ...actual,
        existsSync: (p: string) => isEnv(p) || actual.existsSync(p),
        readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => (isEnv(args[0]) ? "HARNESS_PROBE=from-env-local\n" : actual.readFileSync(...args))) as typeof actual.readFileSync,
      };
    });
    return import("@/__integration__/setup");
  }

  it("never loads .env.local", async () => {
    await loadHarness("127.0.0.1");
    expect(shell.HARNESS_PROBE).toBeUndefined();
  });

  it("refuses to run against a database that is not local", async () => {
    await expect(loadHarness("cluster.example.invalid")).rejects.toThrow(/Refusing to run database tests/);
  });

  it("defaults to 127.0.0.1, takes localhost, and leaves ordinary test runs alone", () => {
    const unset: Record<string, string | undefined> = { DB_INTEGRATION: "1" };
    guardIntegrationDb(unset);
    expect(unset.DSQL_ENDPOINT).toBe("127.0.0.1");
    expect(() => guardIntegrationDb({ DB_INTEGRATION: "1", DSQL_ENDPOINT: "localhost" })).not.toThrow();
    expect(() => guardIntegrationDb({ DSQL_ENDPOINT: "cluster.example.invalid" })).not.toThrow();
  });
});

describe("run-migrations.mjs", () => {
  let dir: string;
  // A copy with no .env.local and no node_modules: a run that gets past the host check stops at loading the driver,
  // before anything could be connected to.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "migrate-guard-"));
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "aws"));
    for (const f of ["scripts/run-migrations.mjs", "scripts/db-target.mjs", "scripts/upgrade-rules.mjs", "aws/schema.sql", "aws/migrations.sql"]) copyFileSync(join(process.cwd(), f), join(dir, f));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const run = (host: string | null, ...args: string[]) => {
    const out = spawnSync(process.execPath, [join(dir, "scripts/run-migrations.mjs"), ...args], { env: { PATH: shell.PATH, ...(host ? { DSQL_ENDPOINT: host } : {}) } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
    return { code: out.status, text: `${out.stdout}${out.stderr}` };
  };

  it("names the host and writes nothing to a remote one without --remote", () => {
    const r = run("cluster.example.invalid");
    expect(r.code).toBe(1);
    expect(r.text).toContain("Database host to be written: cluster.example.invalid (NOT local, from the environment)");
    expect(r.text).toContain("nothing was changed");
    expect(r.text).not.toContain("Cannot find package");
  });

  it("says when the host came from .env.local", () => {
    writeFileSync(join(dir, ".env.local"), "DSQL_ENDPOINT=cluster.example.invalid\n");
    const r = run(null);
    rmSync(join(dir, ".env.local"));
    expect(r.text).toContain("(NOT local, from .env.local)");
    expect(r.text).toContain("nothing was changed");
  });

  it("goes on with --remote, and on a local host without it", () => {
    for (const r of [run("cluster.example.invalid", "--remote"), run("127.0.0.1"), run("localhost")]) {
      expect(r.text).not.toContain("nothing was changed");
      expect(r.text).toContain("Cannot find package 'pg'");
    }
  });

  it("a dry run needs no flag and still names the host", () => {
    const r = run("cluster.example.invalid", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.text).toContain("Database host: cluster.example.invalid");
  });
});

describe("plan-override.mjs", () => {
  let dir: string;
  // As above: no node_modules, so a run that gets past the host check stops at loading the driver.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "override-guard-"));
    mkdirSync(join(dir, "scripts"));
    for (const f of ["scripts/plan-override.mjs", "scripts/db-target.mjs"]) copyFileSync(join(process.cwd(), f), join(dir, f));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const run = (host: string | null, ...args: string[]) => {
    const out = spawnSync(process.execPath, [join(dir, "scripts/plan-override.mjs"), ...args], { env: { PATH: shell.PATH, ...(host ? { DSQL_ENDPOINT: host } : {}) } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
    return { code: out.status, text: `${out.stdout}${out.stderr}` };
  };
  const commands = [["show", "org1"], ["set", "org1", "--reason", "pilot", "--plan", "scale"], ["clear", "org1"]];

  it("names the host and leaves a remote one alone without --remote, whatever the command", () => {
    for (const args of commands) {
      const r = run("cluster.example.invalid", ...args);
      expect(r.code).toBe(1);
      expect(r.text).toContain("Database host: cluster.example.invalid (NOT local, from the environment)");
      expect(r.text).toContain("nothing was read or changed");
      expect(r.text).not.toContain("Cannot find package");
    }
  });

  it("does the same for a host that came from .env.local", () => {
    writeFileSync(join(dir, ".env.local"), "DSQL_ENDPOINT=cluster.example.invalid\n");
    const r = run(null, "clear", "org1");
    rmSync(join(dir, ".env.local"));
    expect(r.text).toContain("(NOT local, from .env.local)");
    expect(r.text).toContain("nothing was read or changed");
  });

  it("goes on with --remote in any position, and on a local host without it", () => {
    for (const r of [run("cluster.example.invalid", "clear", "org1", "--remote"), run("cluster.example.invalid", "--remote", ...commands[1]), run("127.0.0.1", "show", "org1"), run("localhost", ...commands[1])]) {
      expect(r.text).not.toContain("nothing was read or changed");
      expect(r.text).toContain("Cannot find package 'pg'");
    }
  });
});

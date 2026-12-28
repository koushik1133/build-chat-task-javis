/** Database tricks typed into every search box and filter: plain text or a refusal, never a server error. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { call, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, type Handler, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
vi.mock("@/lib/request-limits", async (original) => ({ ...(await original<typeof import("@/lib/request-limits")>()), rateLimitAsync: async () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));

// Sign-in screens need the sign-in service, which is not there in these tests.
const SKIP = /^\/api\/(account|cron|admin|demo|auth|callback|errors|vitals|health|ready|metrics|scim|v1)(\/|$)|\/oauth\/|\/connect\/|\/callback/;
const TRICKS = ["' OR '1'='1", "'; DROP TABLE crm_contacts; --", "%_\\", "\u0000", "-1", "99999999999999999999", "2026-13-45", "<script>alert(1)</script>", "[object Object]"];

describeDb("hostile searches", () => {
  let org: TestOrg;
  beforeAll(async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    org = await createTestOrg("hostile");
    setScope(org);
  });
  afterAll(async () => { vi.unstubAllGlobals(); await cleanupDataIds([org.dataId]); });

  it("no filter of any list breaks", async () => {
    const files = import.meta.glob<Record<string, unknown>>("../app/api/**/route.ts");
    const jobs: Array<{ path: string; load: () => Promise<Record<string, unknown>> }> = [];
    for (const [file, load] of Object.entries(files)) {
      const url = file.replace("../app", "").replace("/route.ts", "");
      if (url.includes("[") || SKIP.test(url)) continue;
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      const keys = new Set([...source.matchAll(/(?:get|has|dateParam|Param)\((?:req, ?)?"(\w+)"/g)].map((m) => m[1]).concat("q", "limit", "cursor"));
      for (const key of keys) for (const trick of TRICKS) jobs.push({ path: `${url}?${key}=${encodeURIComponent(trick)}`, load });
    }
    const broken = new Set<string>();
    let calls = 0;
    await Promise.all(Array.from({ length: 10 }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const GET = (await job.load()).GET as Handler | undefined;
        if (!GET) continue;
        calls += 1;
        const out = await call(GET, req(job.path), {}).catch((err: unknown) => ({ status: 599, text: String(err) }));
        if (out.status >= 500 && out.status !== 501 && out.status !== 503) broken.add(`${job.path} -> ${out.status} ${out.text.slice(0, 160)}`);
      }
    }));
    console.info(`searches: ${calls}`);
    expect(calls).toBeGreaterThan(3_000);
    expect([...broken]).toEqual([]);
    expect(await sql(`SELECT to_regclass('crm_contacts') IS NOT NULL AS ok`)).toEqual([{ ok: true }]);
  }, 300_000);
});

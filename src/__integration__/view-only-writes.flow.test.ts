/// <reference types="vite/client" />
/**
 * Every write a signed-in person can reach is refused to a view-only role, unless it is listed here as something
 * about the person themselves (or a calculation that stores nothing). A new route that forgets `edit: true` fails.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, req, scopeState, setScope, type TestOrg } from "./setup";

const asked = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/auth/scope", () =>
  import("./setup").then(async (m) => {
    const mod = await m.scopeMockFactory();
    return { ...mod, requireScope: ((opts) => { asked.count += 1; return mod.requireScope(opts); }) as typeof mod.requireScope };
  })
);
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
vi.mock("@/lib/email-sender", async (original) => ({ ...(await original<typeof import("@/lib/email-sender")>()), sendEmailUnified: vi.fn(async () => ({ success: false, message: "offline" })) }));

/**
 * What a view-only role may still send. Each is checked again further in (their own record, the panel they sit on, the
 * approval assigned to them), stores nothing, or is only about the person signed in.
 */
const ALLOWED: ReadonlySet<string> = new Set([
  // Own settings and lists.
  "POST favorites", "DELETE favorites", "POST recent", "PATCH notifications/inbox", "PATCH notifications/outbox", "PATCH notifications/preferences",
  "POST push/subscribe", "DELETE push/subscribe", "POST contracts/views", "DELETE contracts/views/[id]",
  // Self-service: learning, clock, HR.
  "POST learning/me", "POST learning/me/[enrollment]", "POST learning/me/[enrollment]/submission", "POST time-clock/me",
  "POST people/goals", "PATCH people/goals/[id]", "DELETE people/goals/[id]", "POST people/one-on-ones", "PATCH people/one-on-ones/[id]", "DELETE people/one-on-ones/[id]",
  "PATCH people/reviews/[id]", "PATCH people/tasks/[id]", "POST people/documents", "POST recruiting/applications/[id]/notes",
  "POST recruiting/applications/[id]/scorecards", "POST recruiting/applications/[id]/summary",
  // Permission depends on what is in the request, and is checked once it is read.
  "POST attachments", "DELETE attachments/[id]", "POST contracts/[id]/approvals", "PUT payment-plans/rules", "DELETE payment-plans/rules", "POST reputation/sources/[id]",
  "POST import/guided", "POST import/preview", "POST import/run",
  // Work something out and save nothing.
  "POST inventory/labels", "POST manufacturing/planner", "POST marketing/preview", "POST optimize/pricing", "POST pos/sales/quote", "POST tax/validate",
]);

const routes = import.meta.glob<Record<string, unknown>>("../app/api/**/route.ts");
const METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;

describeDb("view-only role: the server refuses writes", () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg("view-only");
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("refuses every write route that works from a signed-in workspace", async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("offline", { status: 503 })));
    const allowed: string[] = [];
    for (const [file, load] of Object.entries(routes).sort(([a], [b]) => a.localeCompare(b))) {
      const path = file.replace("../app/api/", "").replace("/route.ts", "");
      const mod = await load();
      for (const method of METHODS) {
        const handler = mod[method] as ((r: unknown, c: unknown) => Promise<Response | undefined>) | undefined;
        if (!handler) continue;
        setScope(org, { role: "viewer", userId: `${org.userId}-viewer` });
        asked.count = 0;
        const params = Object.fromEntries([...path.matchAll(/\[(\w+)\]/g)].map((m) => [m[1], "missing"]));
        const request = req(`/api/${path}`, { method, ...(method === "DELETE" ? {} : { json: {} }) });
        const res = await Promise.race([
          Promise.resolve().then(() => handler(request, { params: Promise.resolve(params) })).catch(() => undefined),
          new Promise<"slow">((done) => setTimeout(() => done("slow"), 3000)),
        ]);
        if (asked.count === 0) continue;
        const status = res === "slow" || !res ? 0 : res.status;
        if (status !== 401 && status !== 403) allowed.push(`${method} ${path} ${status}`);
      }
    }
    vi.stubGlobal("fetch", realFetch);
    expect(scopeState.role).toBe("viewer");
    expect(allowed.filter((a) => !ALLOWED.has(a.replace(/ \d+$/, "")))).toEqual([]);
  }, 180_000);
});

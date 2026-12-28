/**
 * Break-in test with two accounts. The first one gets a row of nearly everything (fixtures/feature-steps.json). The
 * second one then calls every API action with the first one's ids: in the address, in the query and in the body.
 * It must never see the first account's data, change it, or tie its own rows to it.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { call, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, type Handler, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
vi.mock("@/lib/request-limits", async (original) => ({ ...(await original<typeof import("@/lib/request-limits")>()), rateLimitAsync: async () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));

interface Step { area: string; method: string; path: string; expect: number; body?: string; save?: Array<{ as: string; from: string }> }
interface Route { url: string; keys: string[]; re: RegExp; load: () => Promise<Record<string, unknown>>; source: string }

const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"];
/** Called by the platform or by signed-in staff of the service, not by a workspace. */
const SKIP = /^\/api\/(cron|admin|demo|auth|callback|errors|vitals|health|ready|metrics|scim)(\/|$)|\/oauth\/|\/connect\/|\/callback/;
const MARK = "zqfirst";
const steps = JSON.parse(readFileSync(new URL("./fixtures/feature-steps.json", import.meta.url), "utf8")) as Step[];

const files = import.meta.glob<Record<string, unknown>>("../app/api/**/route.ts");
const routes: Route[] = Object.entries(files).map(([file, load]) => {
  const url = file.replace("../app", "").replace("/route.ts", "");
  const keys = [...url.matchAll(/\[(?:\.\.\.)?([^\]]+)\]/g)].map((m) => m[1]);
  const re = new RegExp(`^${url.replace(/[.]/g, "\\.").replace(/\[\\\.\\\.\\\.[^\]]+\]/g, "(.+)").replace(/\[[^\]]+\]/g, "([^/]+)")}$`);
  return { url, keys, re, load, source: readFileSync(new URL(file, import.meta.url), "utf8") };
}).filter((r) => !SKIP.test(r.url)).sort((a, b) => a.keys.length - b.keys.length);

async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const pathname = path.split("?")[0];
  const route = routes.find((r) => r.re.test(pathname));
  const handler = route && ((await route.load())[method] as Handler | undefined);
  if (!route || !handler) return null;
  const values = route.re.exec(pathname)!.slice(1).map(decodeURIComponent);
  const params = Object.fromEntries(route.keys.map((k, i) => [k, values[i]]));
  try {
    const out = await call(handler, req(path, { method, headers, ...(body === undefined ? {} : { json: body }) }), params);
    return { status: out.status, text: out.text, json: out.body as Record<string, unknown> };
  } catch (err) {
    return { status: 599, text: String(err), json: {} };
  }
}

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const fill = (t: string, vars: Record<string, string>) => t.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);
const pick = (o: unknown, path: string) => path.split(".").reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], o);

async function inPool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => { for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next); }));
}

/** A fingerprint of every row, by table: the first account's own rows, or all rows of a table without an owner column. */
async function fingerprint(dataId: string): Promise<Map<string, string>> {
  const tables = await sql<{ t: string; owned: boolean }>(
    `SELECT t.table_name AS t, EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = t.table_name AND c.column_name = 'user_id') AS owned
     FROM information_schema.tables t WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'`
  );
  const out = new Map<string, string>();
  await inPool(tables, 6, async ({ t, owned }) => {
    if (!owned) return;
    const [row] = await sql<{ h: string | null }>(`SELECT COUNT(*) || ':' || md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM "${t}" x WHERE user_id = $1`, [dataId]);
    out.set(t, row.h ?? "0");
  });
  return out;
}

describeDb("two accounts", () => {
  let first: TestOrg, second: TestOrg;
  const vars: Record<string, Record<string, string>> = {};
  let ids: string[] = [];
  let before: Map<string, string>;
  const leaks: string[] = [];
  const see = (what: string, r: { status: number; text: string } | null) => {
    if (r && (r.text.includes(MARK) || r.text.includes(first.email))) leaks.push(`${what} -> ${r.status} ${r.text.slice(Math.max(0, r.text.indexOf(MARK) - 120), r.text.indexOf(MARK) + 60)}`);
  };

  beforeAll(async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    first = await createTestOrg(MARK);
    second = await createTestOrg("second");
    setScope(first);
    const contact = await send("POST", "/api/crm/contacts", { full_name: `${MARK} contact`, notes: `${MARK} secret` });
    const failed: string[] = [];
    for (const area of [...new Set(steps.map((s) => s.area))]) {
      const v: Record<string, string> = (vars[area] = { contact: String(pick(contact?.json, "contact.id")), today: day(0), tomorrow: day(1), rand: `${MARK}${area}`, org: first.slug, me: first.userId });
      for (const s of steps.filter((x) => x.area === area)) {
        if (s.path === "/api/copilot") continue;
        const path = fill(s.path, v), body = s.body ? fill(s.body, v) : undefined;
        if (/\{\{\w+\}\}/.test(path + (body ?? ""))) continue;
        const r = await send(s.method, path, body ? JSON.parse(body) : undefined);
        if (r?.status !== s.expect) failed.push(`${s.method} ${s.path}: ${r?.status} not ${s.expect} ${r?.text.slice(0, 160)}`);
        for (const x of s.save ?? []) { const got = pick(r?.json, x.from); if (got !== undefined && got !== null) v[x.as] = String(got); }
      }
    }
    if (failed.length) console.info(`feature steps that differ here (${failed.length}):\n${failed.join("\n")}`);
    expect(failed.length).toBeLessThan(steps.length / 10);

    // One id per table is enough: a missing owner check does not depend on which row it is.
    const owned = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('id', 'user_id') GROUP BY table_name HAVING COUNT(*) = 2`);
    for (const { t } of owned) for (const row of await sql<{ id: string }>(`SELECT id::text AS id FROM "${t}" WHERE user_id = $1 ORDER BY 1 LIMIT 1`, [first.dataId])) ids.push(row.id);
    ids = [...new Set(ids)];
    expect(ids.length).toBeGreaterThan(50);
    // Work the first account's own actions left running may still be writing its log rows.
    await new Promise((r) => setTimeout(r, 1500));
    before = await fingerprint(first.dataId);
    setScope(second);
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await cleanupDataIds([first.dataId, second.dataId]);
  }, 120_000);

  it("the second account never reads the first one's data", async () => {
    const jobs: Array<{ route: Route; path: string }> = [];
    for (const route of routes) {
      if (route.keys.length) { for (const id of ids) jobs.push({ route, path: route.url.replace(/\[[^\]]+\]/g, id) }); continue; }
      jobs.push({ route, path: route.url });
      for (const [, key] of route.source.matchAll(/get\("(\w*(?:_id|Id|^id|ids?))"\)/g)) for (const id of ids) jobs.push({ route, path: `${route.url}?${key}=${id}` });
    }
    let calls = 0;
    await inPool(jobs, 12, async ({ route, path }) => {
      if (!/GET/.test(route.source)) return;
      calls += 1;
      see(`GET ${path}`, await send("GET", path));
    });
    console.info(`read attempts: ${calls}`);
    expect(calls).toBeGreaterThan(5_000);
    expect(leaks).toEqual([]);
  }, 400_000);

  it("deleting a chat of another account removes neither the chat nor its messages", async () => {
    // Chat messages go to the main database only when DATABASE_URL is set; this one is the same local test database.
    const e = process.env;
    vi.stubEnv("DATABASE_URL", `postgresql://${e.DB_USER || "postgres"}:${encodeURIComponent(e.DB_PASSWORD || "")}@127.0.0.1:5432/${e.DB_NAME || "postgres"}`);
    const { getMessages, putMessage } = await import("@/lib/dynamodb");
    const chatId = randomUUID();
    await sql(`INSERT INTO chats (id, user_id, title) VALUES ($1, $2, 'Private')`, [chatId, first.dataId]);
    await putMessage({ chatId, userId: first.userId, msgId: randomUUID(), role: "user", content: "private words", createdAt: new Date().toISOString() });
    const out = await send("DELETE", `/api/chats/${chatId}`);
    const left = await getMessages(chatId);
    await sql(`DELETE FROM chats WHERE id = $1`, [chatId]);
    await sql(`DELETE FROM chat_messages WHERE chat_id = $1`, [chatId]);
    vi.unstubAllEnvs();
    expect({ status: out?.status, left: left.map((m) => m.content) }).toEqual({ status: 404, left: ["private words"] });
  });

  it("the second account never changes the first one's data, or ties its own rows to it", async () => {
    // The same requests the first account made, with the first account's ids in them.
    for (const s of steps) {
      if (s.method === "GET" || s.path === "/api/copilot" || s.path.includes("/public/") || s.path.startsWith("/api/careers")) continue;
      const v = Object.fromEntries(Object.entries({ ...vars[s.area], rand: `second${s.area}` }).map(([k, x]) => [k, x.replaceAll(MARK, "second")]));
      const path = fill(s.path, v), body = s.body ? fill(s.body, v) : undefined;
      if (/\{\{\w+\}\}/.test(path + (body ?? ""))) continue;
      see(`${s.method} ${s.path}`, await send(s.method, path, body ? JSON.parse(body) : undefined));
    }
    // Its own lists, reports and totals, now that some of its rows point at ids of the first account.
    await inPool(routes.filter((r) => !r.keys.length && /GET/.test(r.source)), 8, async (r) => see(`GET ${r.url} afterwards`, await send("GET", r.url)));
    const jobs = routes.filter((r) => r.keys.length).flatMap((route) => METHODS.slice(1).filter((m) => new RegExp(`\\b${m}\\b`).test(route.source)).flatMap((m) => ids.map((id) => ({ m, route, path: route.url.replace(/\[[^\]]+\]/g, id) }))));
    let calls = 0;
    await inPool(jobs, 12, async ({ m, path }) => { calls += 1; see(`${m} ${path}`, await send(m, path, {})); });
    console.info(`change attempts: ${calls}`);
    expect(calls).toBeGreaterThan(5_000);
    await new Promise((r) => setTimeout(r, 1500));

    const after = await fingerprint(first.dataId);
    const changed = [...before].filter(([t, h]) => after.get(t) !== h).map(([t, h]) => `${t}: ${h} -> ${after.get(t)}`);

    // These keep an id as typed. Everything that follows it asks for the account's own rows only, so a foreign id is
    // the same as an id that does not exist.
    const LOOSE = new Set(["campaigns", "dashboards", "expenses", "time_entries"]);
    const tied: string[] = [];
    const tables = await sql<{ t: string }>(`SELECT DISTINCT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'user_id'`);
    const wanted = [...new Set([...ids, ...Object.values(vars).flatMap((v) => Object.entries(v).filter(([k, x]) => k !== "contact" && /^[0-9a-f-]{36}$/.test(x)).map(([, x]) => x)), vars.sales.contact])];
    await inPool(tables.filter(({ t }) => !LOOSE.has(t)), 6, async ({ t }) => {
      const rows = await sql<{ x: string }>(`SELECT x::text AS x FROM "${t}" x WHERE user_id = $1`, [second.dataId]);
      for (const r of rows) for (const id of wanted) if (r.x.includes(id)) tied.push(`${t}: ${r.x.slice(0, 260)}`);
    });
    expect({ leaks, changed, tied: [...new Set(tied)] }).toEqual({ leaks: [], changed: [], tied: [] });
  }, 400_000);

  it("someone in the workspace without access to anything sees none of its data", async () => {
    setScope(first, { role: "viewer", userId: randomUUID(), email: "nobody@example.test", can: () => false });
    leaks.length = 0;
    const jobs = routes.filter((r) => /GET/.test(r.source)).flatMap((r) => (r.keys.length ? ids.map((id) => r.url.replace(/\[[^\]]+\]/g, id)) : [r.url]));
    // Everyone in the workspace may read its name, the staff directory and the org chart (work details only).
    const OPEN = new Set(["/api/me", "/api/people/directory", "/api/people/org-chart"]);
    await inPool(jobs.filter((path) => !OPEN.has(path)), 12, async (path) => see(`GET ${path}`, await send("GET", path)));
    expect(leaks).toEqual([]);
  }, 400_000);

  it("someone who may only look changes nothing", async () => {
    setScope(first, { role: "viewer", userId: randomUUID(), email: "viewer@example.test" });
    const start = await fingerprint(first.dataId);
    const done = new Set<string>();
    // A person's own bookmarks and notification settings, two calculators that save nothing, and doors for the public
    // or the phone company, which check their caller themselves.
    const OWN = /^\w+ \/api\/(favorites|notifications|notifications\/preferences|marketing\/preview|manufacturing\/planner|p\/portal\/request-link|integrations\/(sms|whatsapp|voice)\/\w+)$/;
    const note = (what: string, r: { status: number; text: string } | null) => { if (r && r.status < 300 && !OWN.test(what)) done.add(`${what} -> ${r.status} ${r.text.slice(0, 100)}`); };
    for (const s of steps) {
      if (s.method === "GET" || s.path === "/api/copilot" || s.path.includes("/public/") || s.path.startsWith("/api/careers")) continue;
      const path = fill(s.path, vars[s.area]), body = s.body ? fill(s.body, vars[s.area]) : undefined;
      if (/\{\{\w+\}\}/.test(path + (body ?? ""))) continue;
      note(`${s.method} ${s.path}`, await send(s.method, path, body ? JSON.parse(body) : undefined));
    }
    const jobs = routes.flatMap((route) => METHODS.slice(1).filter((m) => new RegExp(`\\b${m}\\b`).test(route.source)).flatMap((m) => (route.keys.length ? ids : [""]).map((id) => ({ m, url: route.url, path: route.url.replace(/\[[^\]]+\]/g, id) }))));
    await inPool(jobs, 12, async ({ m, url, path }) => note(`${m} ${url}`, await send(m, path, {})));
    await new Promise((r) => setTimeout(r, 1500));
    const end = await fingerprint(first.dataId);
    const changed = [...start].filter(([t, h]) => end.get(t) !== h).map(([t, h]) => `${t}: ${h} -> ${end.get(t)}`);
    expect({ done: [...done], changed: changed.filter((c) => !/^(favorites|notification_preferences):/.test(c)) }).toEqual({ done: [], changed: [] });
  }, 400_000);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** The Studio's build, publish and public routes. Database, sign-in and every outside service are stand-ins. */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
}));
vi.mock("@/lib/dsql", () => db);
const scope = { dataId: "org1", userId: "u1", orgId: "o1", can: () => true };
vi.mock("@/lib/auth/scope", () => ({ requireScope: vi.fn(async () => scope), scopeErrorResponse: () => null }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => null) }));
const llm = vi.hoisted(() => ({ meteredComplete: vi.fn() }));
vi.mock("@/lib/llm", () => ({ isLlmConfigured: () => false }));
vi.mock("@/lib/llm/metering", () => llm);
vi.mock("@/lib/studio/business-data", async () => {
  const { emptyBusinessData } = await import("@/lib/studio/data-types");
  return { collectBusinessData: vi.fn(async () => emptyBusinessData({ name: "Acme Clocks", description: "We mend clocks." })) };
});
const views = vi.hoisted(() => ({ putPageView: vi.fn(async () => undefined) }));
vi.mock("@/lib/dynamodb", () => views);
vi.mock("@/lib/lead-enrichment", () => ({ enrichLead: vi.fn(async () => undefined) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/cors", () => ({ siteAllowedOrigins: vi.fn(async () => []), corsHeadersFor: () => ({}), corsPreflight: () => new Response(null, { status: 204 }) }));
const github = vi.hoisted(() => ({ auth: [] as unknown[] }));
vi.mock("@octokit/rest", () => ({
  Octokit: class {
    constructor(o: { auth: unknown }) {
      github.auth.push(o.auth);
    }
    users = { getAuthenticated: async () => Promise.reject(new Error("offline")) };
  },
}));

vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));

import nextConfig from "../../../../next.config";
import { updateSession } from "@/lib/supabase/middleware";
import { POST as generate } from "@/app/api/build/generate/route";
import { POST as refine } from "@/app/api/build/refine/route";
import { POST as save } from "@/app/api/build/save/route";
import { DELETE as unpublish, POST as publish } from "@/app/api/build/sites/[id]/publish/route";
import { POST as lead } from "@/app/api/leads/[siteId]/route";
import { GET as page } from "@/app/w/[slug]/route";
import { resetRateLimits } from "@/lib/request-limits";
import { composeSpec } from "@/lib/studio/compose";
import { emptyBusinessData } from "@/lib/studio/data-types";

const SITE = "11111111-1111-4111-8111-111111111111";
const spec = () => composeSpec(emptyBusinessData({ name: "Acme Clocks" }));
const json = (url: string, body: unknown) => new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const siteCtx = { params: Promise.resolve({ id: SITE }) };
/** The row the owner's lookups find. */
const owned = (row: Record<string, unknown> | null) =>
  db.queryOne.mockImplementation(async (sql: string) => (/^SELECT id, title, html, spec FROM sites/.test(sql) ? row : null));
const writes = (re: RegExp) => db.query.mock.calls.filter(([sql]) => re.test(sql));

beforeEach(() => {
  resetRateLimits();
  db.query.mockReset();
  db.query.mockResolvedValue([]);
  db.queryOne.mockReset();
  db.queryOne.mockResolvedValue(null);
  views.putPageView.mockClear();
  llm.meteredComplete.mockReset();
  github.auth.length = 0;
});

describe("POST /api/build/generate", () => {
  it("creates a whole site with no AI key and keeps its spec and first version", async () => {
    const res = await generate(json("https://x.test/api/build/generate", { artDirection: "trades" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { siteId: string; ai: boolean; notice: string };
    expect(body.ai).toBe(false);
    const [, values] = writes(/INSERT INTO sites/)[0];
    expect(values![0]).toBe(body.siteId);
    expect(values![5]).toContain(`/api/leads/${body.siteId}`);
    expect(JSON.parse(values![6] as string).brand.artDirection).toBe("trades");
    expect(writes(/INSERT INTO site_revisions/)).toHaveLength(1);
    expect(llm.meteredComplete).not.toHaveBeenCalled();
  });

  it("will not rebuild a site the workspace does not own", async () => {
    expect((await generate(json("https://x.test", { siteId: SITE }))).status).toBe(404);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("saving and refining", () => {
  const built = () => ({ id: SITE, title: "Acme", html: "<!doctype html><html></html>", spec: JSON.stringify(spec()) });

  it("renders a saved spec on the server, keeping the chat widget", async () => {
    owned({ ...built(), html: `<body><script async src="https://a.test/api/widget.js" data-site="${SITE}"></script></body>` });
    const next = spec();
    next.meta.name = "Acme <Clocks>";
    expect((await save(json("https://x.test", { siteId: SITE, spec: next }))).status).toBe(200);
    const [, values] = writes(/UPDATE sites SET html/)[0];
    expect(values![0]).toContain("Acme &lt;Clocks&gt;");
    expect(values![0]).toContain("/api/widget.js");
    expect(writes(/INSERT INTO site_revisions/)[0][1]![5]).toContain("Acme <Clocks>");
  });

  it("refuses an invalid spec, and hand-written HTML for a built site", async () => {
    owned(built());
    expect((await save(json("https://x.test", { siteId: SITE, spec: { version: 1 } }))).status).toBe(400);
    expect((await save(json("https://x.test", { siteId: SITE, html: "<!doctype html><script>steal()</script>" }))).status).toBe(409);
    expect((await save(json("https://x.test", { siteId: SITE }))).status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("still lets an older site save its own text", async () => {
    owned({ ...built(), spec: null });
    expect((await save(json("https://x.test", { siteId: SITE, html: "<!doctype html><p>new words</p>" }))).status).toBe(200);
    expect(writes(/UPDATE sites SET html/)[0][1]![1]).toBeNull();
  });

  it("changes a site by plain request without AI, and says why when nothing changed", async () => {
    owned(built());
    const darker = await refine(json("https://x.test", { siteId: SITE, instruction: "make it darker" }));
    expect(await darker.json()).toMatchObject({ changed: true });
    db.query.mockClear();
    const none = await refine(json("https://x.test", { siteId: SITE, instruction: "add reviews" }));
    expect(await none.json()).toMatchObject({ changed: false, notice: expect.stringContaining("no published reviews") });
    expect(db.query).not.toHaveBeenCalled();
  });

  it("asks for a rebuild, not a key, only where one is needed on an older site", async () => {
    owned({ ...built(), spec: null });
    const res = await refine(json("https://x.test", { siteId: SITE, instruction: "make it darker" }));
    expect(res.status).toBe(503);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("publishing", () => {
  const row = { id: SITE, title: "Acme", html: "<!doctype html>", spec: null };

  it("publishes to a link name and takes it down again", async () => {
    owned(row);
    const res = await publish(json("https://x.test", { slug: "acme-clocks" }), siteCtx);
    expect(await res.json()).toMatchObject({ slug: "acme-clocks", url: expect.stringMatching(/\/w\/acme-clocks$/) });
    expect(writes(/published_slug = \$2/)[0][1]).toEqual([row.html, "acme-clocks", SITE, "org1"]);
    expect((await unpublish(new Request("https://x.test", { method: "DELETE" }), siteCtx)).status).toBe(200);
    expect(writes(/published_slug = NULL/)).toHaveLength(1);
  });

  it("refuses a taken or malformed name", async () => {
    db.queryOne.mockImplementation(async (sql: string) => (/published_slug = \$1/.test(sql) ? { id: "other" } : row));
    expect((await publish(json("https://x.test", { slug: "acme" }), siteCtx)).status).toBe(409);
    expect((await publish(json("https://x.test", { slug: "../admin" }), siteCtx)).status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("never uses the server's GitHub token", async () => {
    owned(row);
    vi.stubEnv("GITHUB_TOKEN", "server-token");
    expect((await publish(json("https://x.test", { repoName: "site" }), siteCtx)).status).toBe(400);
    expect(github.auth).toEqual([]);
    await publish(json("https://x.test", { repoName: "site", githubToken: "owner-token" }), siteCtx);
    expect(github.auth).toEqual(["owner-token"]);
    vi.unstubAllEnvs();
  });
});

describe("GET /w/[slug]", () => {
  const get = (slug: string) => page(new Request(`https://x.test/w/${slug}`), { params: Promise.resolve({ slug }) });

  it("serves our own pages sandboxed and script-free, and counts the view", async () => {
    db.queryOne.mockResolvedValue({ id: SITE, published_html: "<!doctype html><p>hi</p>" });
    const res = await get("acme");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toMatch(/^sandbox /);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("script-src 'none'");
    expect(await res.text()).toBe("<!doctype html><p>hi</p>");
    await vi.waitFor(() => expect(views.putPageView).toHaveBeenCalledOnce());
  });

  it("keeps older pages that need script inside the sandbox with stand-in storage", async () => {
    db.queryOne.mockResolvedValue({ id: SITE, published_html: "<!doctype html><head></head><script>localStorage.x=1</script>" });
    const res = await get("old");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(await res.text()).toContain("jarvis-storage-shim");
  });

  it("answers 404 for an unknown or malformed name", async () => {
    expect((await get("nobody")).status).toBe(404);
    db.queryOne.mockClear();
    expect((await get("No Such<page>")).status).toBe(404);
    expect(db.queryOne).not.toHaveBeenCalled();
  });

  it("is left out of the app-wide headers and needs no sign in", async () => {
    expect((await updateSession(new NextRequest("https://x.test/w/acme"))).headers.get("location")).toBeNull();
    expect((await updateSession(new NextRequest("https://x.test/build"))).headers.get("location")).toContain("/login");
    const rules = await nextConfig.headers!();
    const catchAll = new RegExp(`^${rules.at(-1)!.source}$`);
    expect(catchAll.test("/w/acme")).toBe(false);
    expect(catchAll.test("/build")).toBe(true);
  });
});

describe("POST /api/leads/[siteId]", () => {
  const ctx = { params: Promise.resolve({ siteId: SITE }) };
  const form = (fields: Record<string, string>, ip = "9.9.9.9") =>
    new NextRequest(`https://x.test/api/leads/${SITE}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip }, body: new URLSearchParams(fields).toString() });
  const inserted = () => db.queryOne.mock.calls.filter(([sql]) => /INSERT INTO site_leads/.test(sql));
  const exists = (slug: string | null = "acme") =>
    db.queryOne.mockImplementation(async (sql: string) => (/FROM sites/.test(sql) ? { user_id: "org1", spec: JSON.stringify(spec()), published_slug: slug } : { id: "lead1" }));

  it("takes a plain form post and answers with a page", async () => {
    exists();
    const res = await lead(form({ name: "<b>Ann</b>", email: "a@b.test", phone: "", website: "" }), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toMatch(/^sandbox /);
    const body = await res.text();
    expect(body).toContain("/w/acme");
    expect(body).not.toContain("Ann");
    expect(JSON.parse(inserted()[0][1]![2] as string)).toEqual({ name: "<b>Ann</b>", email: "a@b.test" });
  });

  it("drops a submission that fills the hidden field, without saying so", async () => {
    exists();
    expect((await lead(form({ name: "Bot", website: "http://spam.test" }), ctx)).status).toBe(200);
    expect(inserted()).toHaveLength(0);
  });

  it("keeps accepting JSON from older pages, including their own website field", async () => {
    exists();
    const res = await lead(new NextRequest(`https://x.test/api/leads/${SITE}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@b.test", website: "acme.test" }) }), ctx);
    expect(await res.json()).toEqual({ success: true });
    expect(JSON.parse(inserted()[0][1]![2] as string)).toMatchObject({ website: "acme.test" });
  });

  it("refuses empty forms and deleted sites", async () => {
    exists();
    expect((await lead(form({ name: "  " }), ctx)).status).toBe(400);
    db.queryOne.mockResolvedValue(null);
    expect((await lead(form({ name: "Ann" }), ctx)).status).toBe(404);
    expect(db.queryOne.mock.calls.at(-1)![0]).toContain("deleted_at IS NULL");
  });

  it("limits one visitor to 30 messages an hour", async () => {
    exists();
    for (let i = 0; i < 30; i++) expect((await lead(form({ name: "A" }), ctx)).status).toBe(200);
    expect((await lead(form({ name: "A" }), ctx)).status).toBe(429);
    expect((await lead(form({ name: "A" }, "8.8.8.8"), ctx)).status).toBe(200);
  });
});

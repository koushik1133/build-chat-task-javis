/**
 * AI Studio under attack, against the real route handlers and a real local Postgres: a model that writes good, broken
 * or hostile replies, a second workspace poking at the first one's site, hostile business details, and the public form
 * and visit counter. The model is always a stand-in. Skipped unless DB_INTEGRATION=1; STUDIO_PG_PORT as in the flow test.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "@/__integration__/setup";
import { completeWithTools } from "@/lib/llm/router";
import { putPageView } from "@/lib/dynamodb";
import { enrichLead } from "@/lib/lead-enrichment";
import * as api from "../api";
import { moveSection } from "../spec-edit";

vi.mock("@/lib/auth/scope", () => import("@/__integration__/setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("@/__integration__/setup").then((m) => m.supabaseMockFactory()));
vi.mock("@/lib/dynamodb", async (original) => ({ ...(await original<object>()), putPageView: vi.fn(async () => undefined), getPageViews: vi.fn(async () => []) }));
vi.mock("@/lib/llm/router", async (original) => ({ ...(await original<object>()), completeWithTools: vi.fn() }));
vi.mock("pg", async (original) => {
  const real = await original<typeof import("pg")>();
  const port = Number(process.env.STUDIO_PG_PORT) || 5432;
  class Pool extends real.Pool {
    constructor(config?: import("pg").PoolConfig) {
      super({ ...config, port });
    }
  }
  return { ...real, Pool, default: { ...real, Pool } };
});

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const ROUTES: Array<[RegExp, () => Promise<unknown>, string[]]> = [
  [/^\/api\/build\/sites$/, () => import("@/app/api/build/sites/route"), []],
  [/^\/api\/build\/sites\/([^/]+)$/, () => import("@/app/api/build/sites/[id]/route"), ["id"]],
  [/^\/api\/build\/sites\/([^/]+)\/history$/, () => import("@/app/api/build/sites/[id]/history/route"), ["id"]],
  [/^\/api\/build\/sites\/([^/]+)\/revert$/, () => import("@/app/api/build/sites/[id]/revert/route"), ["id"]],
  [/^\/api\/build\/sites\/([^/]+)\/publish$/, () => import("@/app/api/build/sites/[id]/publish/route"), ["id"]],
  [/^\/api\/build\/sites\/([^/]+)\/leads$/, () => import("@/app/api/build/sites/[id]/leads/route"), ["id"]],
  [/^\/api\/build\/generate$/, () => import("@/app/api/build/generate/route"), []],
  [/^\/api\/build\/refine$/, () => import("@/app/api/build/refine/route"), []],
  [/^\/api\/build\/save$/, () => import("@/app/api/build/save/route"), []],
  [/^\/api\/build\/suggest$/, () => import("@/app/api/build/suggest/route"), []],
  [/^\/api\/build\/security$/, () => import("@/app/api/build/security/route"), []],
  [/^\/w\/([^/]+)$/, () => import("@/app/w/[slug]/route"), ["slug"]],
  [/^\/api\/leads\/([^/]+)$/, () => import("@/app/api/leads/[siteId]/route"), ["siteId"]],
  [/^\/api\/analytics\/([^/]+)$/, () => import("@/app/api/analytics/[siteId]/route"), ["siteId"]],
  [/^\/api\/widget\/settings$/, () => import("@/app/api/widget/settings/route"), []],
];

async function serve(url: string, init: RequestInit = {}): Promise<Response> {
  for (const [pattern, load, names] of ROUTES) {
    const hit = pattern.exec(url);
    if (!hit) continue;
    const handler = ((await load()) as Record<string, Handler>)[init.method ?? "GET"];
    const params = Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(hit[i + 1])]));
    return handler(new Request(`http://localhost:3001${url}`, init), { params: Promise.resolve(params) });
  }
  throw new Error(`no route for ${url}`);
}

const model = vi.mocked(completeWithTools);
const says = (content: string) => model.mockResolvedValue({ content, provider: "test", model: "test-model", promptTokens: 10, completionTokens: 10 } as never);
const post = (url: string, body: unknown) => serve(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const form = (siteId: string, body: string, headers: Record<string, string> = {}) => serve(`/api/leads/${siteId}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body });

/** Nothing a visitor's browser could run or be sent somewhere unsafe by. */
function expectInert(html: string) {
  expect(html).not.toMatch(/<script|<iframe|<object|<img src=x|<\/style><b>/i);
  const targets = [...html.matchAll(/<[a-z][^>]*?\s(?:href|src|action)="([^"]*)"/gi)].map((m) => m[1]);
  expect(targets.filter((t) => /^\s*(?:javascript|data:text|vbscript)|^\/\/|evil\.example/i.test(t))).toEqual([]);
}

const XSS = `"><script>alert(1)</script><img src=x onerror=alert(2)></style><b>`;
const HOSTILE_DRAFT = JSON.stringify({
  artDirection: "constructor",
  brand: { primary: "#fff;}body{display:none}", fonts: "toString", mode: "</style><script>" },
  meta: { name: XSS, tagline: XSS, description: XSS },
  pages: [
    {
      id: "__proto__",
      title: XSS,
      sections: [
        { type: "hero", heading: XSS, body: XSS, actions: [{ kind: "url", label: "Go", url: "javascript:alert(1)" }] },
        { type: "gallery", items: [{ title: XSS, image: "https://evil.example/x.png", link: { kind: "url", url: "https://evil.example" } }] },
        { type: "faq", variant: "__proto__", tone: "url(//evil.example)", items: [{ title: XSS, text: XSS }] },
      ],
    },
  ],
});

describeDb("AI Studio under attack", () => {
  let owner: TestOrg;
  let other: TestOrg;
  let siteId = "";
  const slug = () => `sec-${owner.slug}`.slice(0, 40).replace(/-+$/, "");

  beforeAll(async () => {
    owner = await createTestOrg("studio-a");
    other = await createTestOrg("studio-b");
    await sql(`INSERT INTO business_profile (user_id, company_name, industry, stage, team_size, product_desc, geography) VALUES ($1, 'Pipe Works', 'Plumber', '', '', 'We fix leaks and fit boilers across town.', 'Old Town')`, [owner.dataId]);
    vi.stubEnv("GROQ_API_KEY", "test-key-never-sent");
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => serve(url, init));
  });
  beforeEach(() => {
    setScope(owner);
    model.mockReset();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    for (const t of [owner, other]) await sql(`DELETE FROM site_leads WHERE user_id = $1`, [t.dataId]).catch(() => undefined);
    await cleanupDataIds([owner.dataId, other.dataId]);
  });

  it("uses a good reply, and says so when it cannot", async () => {
    says(JSON.stringify({ pages: [{ sections: [{ type: "hero", id: "hero", heading: "Leaks fixed the same week" }] }] }));
    const good = await api.generateSite({ artDirection: "trades" });
    siteId = good.siteId;
    expect(good.notice).toBeFalsy();
    expect((await api.getSite(siteId)).html).toContain("Leaks fixed the same week");

    for (const reply of ["I am sorry, I cannot do that.", '{"pages": [{"sections": [', "[1,2,3]", "{}"]) {
      model.mockReset();
      says(reply);
      const made = await api.generateSite({ artDirection: "trades" });
      expect(made.notice).toMatch(/could not be used/);
      expect(model).toHaveBeenCalledTimes(2);
      expect((await api.getSite(made.siteId)).spec?.pages[0].sections.length).toBeGreaterThan(1);
      await api.deleteSite(made.siteId);
    }

    model.mockReset();
    model.mockRejectedValue(Object.assign(new Error("upstream 500"), { status: 500 }));
    const down = await api.generateSite({ artDirection: "trades" });
    expect(down.notice).toMatch(/did not answer/);
    // A failed request to change the site leaves it as it was.
    const before = (await api.getSite(down.siteId)).html;
    await expect(api.refineSite(down.siteId, "Make the wording warmer")).rejects.toMatchObject({ status: 502 });
    expect((await api.getSite(down.siteId)).html).toBe(before);
    await api.deleteSite(down.siteId);
  });

  it("publishes nothing runnable from a hostile reply, hostile business details or hostile edits", async () => {
    says(HOSTILE_DRAFT);
    await api.refineSite(siteId, "Make the wording warmer");
    await api.publishSite(siteId, slug());
    let page = await serve(`/w/${slug()}`);
    expect(page.headers.get("content-security-policy")).toContain("script-src 'none'");
    expect(page.headers.get("content-security-policy")).toMatch(/^sandbox(?!.*allow-same-origin)/);
    expectInert(await page.text());

    await sql(`UPDATE business_profile SET company_name = $2, product_desc = $2, geography = $2 WHERE user_id = $1`, [owner.dataId, XSS]);
    const made = await api.generateSite({ artDirection: "salon" });
    await api.publishSite(made.siteId, `${slug().slice(0, 36)}-x`);
    page = await serve(`/w/${slug().slice(0, 36)}-x`);
    expectInert(await page.text());
    await api.deleteSite(made.siteId);
    await sql(`UPDATE business_profile SET company_name = 'Pipe Works', product_desc = 'We fix leaks and fit boilers across town.', geography = 'Old Town' WHERE user_id = $1`, [owner.dataId]);

    const spec = (await api.getSite(siteId)).spec!;
    const bad = [
      { ...spec, contact: { ...spec.contact, social: [{ network: "instagram", url: "javascript:alert(1)" }] } },
      { ...spec, brand: { ...spec.brand, palette: { ...spec.brand.palette, primary: "red;}</style><script>" } } },
      { ...spec, brand: { ...spec.brand, logo: "javascript:alert(1)" } },
    ];
    for (const attempt of bad) expect((await post("/api/build/save", { siteId, spec: attempt })).status).toBe(400);
    expect((await post("/api/build/save", { siteId, html: "<!DOCTYPE html><script>alert(1)</script>" })).status).toBe(409);
  });

  it("keeps a new section order on the public page", async () => {
    says("not used");
    const made = await api.generateSite({ artDirection: "general" });
    const spec = (await api.getSite(made.siteId)).spec!;
    const ids = spec.pages[0].sections.map((s) => s.id);
    const moved = moveSection(spec, ids[ids.length - 1], -1);
    await api.saveSpec(made.siteId, moved);
    expect((await api.getSite(made.siteId)).spec!.pages[0].sections.map((s) => s.id)).toEqual(moved.pages[0].sections.map((s) => s.id));
    await api.publishSite(made.siteId, `${slug().slice(0, 36)}-o`);
    const html = await (await serve(`/w/${slug().slice(0, 36)}-o`)).text();
    const at = moved.pages[0].sections.filter((s) => !s.hidden).map((s) => html.indexOf(`id="s-${s.id}"`)).filter((i) => i >= 0);
    expect(at.length).toBeGreaterThan(1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    await api.deleteSite(made.siteId);
  });

  it("adds and removes the chat widget on the live page, and a restore does not undo a removal", async () => {
    const live = async () => (await serve(`/w/${slug()}`)).text();
    const draftBefore = (await api.getSite(siteId)).html;
    await api.saveSpec(siteId, { ...(await api.getSite(siteId)).spec!, form: { ...(await api.getSite(siteId)).spec!.form, submitLabel: "Not published yet" } });
    expect((await post("/api/widget/settings", { siteId, action: "install" })).status).toBe(200);
    expect(await live()).toContain(`data-site="${siteId}"`);
    expect(await live()).not.toContain("Not published yet");
    const withChat = (await api.getHistory(siteId)).at(-1)!.id;
    await api.saveSpec(siteId, (await api.getSite(siteId)).spec!);
    const installedVersion = (await api.getHistory(siteId)).at(-1)!.id;
    expect(installedVersion).not.toBe(withChat);
    expect((await post("/api/widget/settings", { siteId, action: "uninstall" })).status).toBe(200);
    expect(await live()).not.toContain("/api/widget.js");
    await api.revertSite(siteId, installedVersion);
    expect((await api.getSite(siteId)).html).not.toContain("/api/widget.js");
    expect(draftBefore).not.toContain("/api/widget.js");
  });

  it("gives another workspace nothing", async () => {
    const revision = (await api.getHistory(siteId))[0].id;
    const before = await sqlOne<{ html: string; published_slug: string }>(`SELECT html, published_slug FROM sites WHERE id = $1`, [siteId]);
    setScope(other);
    expect((await api.listSites()).map((s) => s.id)).not.toContain(siteId);
    for (const path of ["", "/history", "/leads"]) expect((await serve(`/api/build/sites/${siteId}${path}`)).status).toBe(404);
    expect((await post("/api/build/refine", { siteId, instruction: "Make it darker" })).status).toBe(404);
    expect((await post("/api/build/save", { siteId, html: "<!DOCTYPE html><title>mine now</title>" })).status).toBe(404);
    expect((await post("/api/build/suggest", { siteId })).status).toBe(404);
    expect((await post("/api/build/security", { siteId })).status).toBe(404);
    expect((await post("/api/build/generate", { siteId })).status).toBe(404);
    expect((await post(`/api/build/sites/${siteId}/revert`, { revisionId: revision })).status).toBe(404);
    expect((await post(`/api/build/sites/${siteId}/publish`, { slug: "stolen" })).status).toBe(404);
    expect((await serve(`/api/build/sites/${siteId}/publish`, { method: "DELETE" })).status).toBe(404);
    await serve(`/api/build/sites/${siteId}`, { method: "DELETE" });

    // Their own site cannot take the address, or borrow a version of ours.
    says("{}");
    const theirs = await api.generateSite({ artDirection: "general" });
    expect((await post(`/api/build/sites/${theirs.siteId}/publish`, { slug: slug() })).status).toBe(409);
    expect((await post(`/api/build/sites/${theirs.siteId}/revert`, { revisionId: revision })).status).toBe(404);
    expect(await sqlOne(`SELECT html, published_slug FROM sites WHERE id = $1`, [siteId])).toEqual(before);
    await api.deleteSite(theirs.siteId);
  });

  it("takes enquiries within limits and drafts the business's own reply, inside its AI budget", async () => {
    const visitor = { "x-forwarded-for": "203.0.113.7" };
    model.mockResolvedValue({ content: "Summary: Wants a quote.\nSubject: Your leak\nBody:\nHi Sam, thanks for writing. When can we visit?", provider: "test", model: "test-model", promptTokens: 20, completionTokens: 20 } as never);
    expect((await form(siteId, "name=Bot&website=spam", visitor)).status).toBe(200);
    expect((await form(siteId, "name=", visitor)).status).toBe(400);
    expect((await form(siteId, `message=${"a".repeat(20_000)}`, visitor)).status).toBe(413);
    const sent = await form(siteId, `name=Sam&email=sam%40example.test&message=${encodeURIComponent(XSS)}`, visitor);
    expect(sent.status).toBe(200);
    expectInert(await sent.text());

    const leads = await sqlOne<{ n: string; id: string }>(`SELECT COUNT(*) AS n, MIN(id::text) AS id FROM site_leads WHERE site_id = $1`, [siteId]);
    expect(Number(leads?.n)).toBe(1);
    model.mockClear();
    await enrichLead(leads!.id, owner.dataId);
    const prompt = JSON.stringify(model.mock.calls[0][0]);
    expect(prompt).toContain("Pipe Works");
    expect(prompt).not.toMatch(/AI business platform|cold email/i);
    const row = await sqlOne<{ draft_email_subject: string; draft_email_body: string; research_summary: string }>(`SELECT draft_email_subject, draft_email_body, research_summary FROM site_leads WHERE id = $1`, [leads!.id]);
    expect(row).toEqual({ draft_email_subject: "Your leak", draft_email_body: "Hi Sam, thanks for writing. When can we visit?", research_summary: "Wants a quote." });
    const used = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = $1 AND feature = 'other'`, [owner.dataId]);
    expect(Number(used?.n)).toBeGreaterThan(0);
    expect(await enrichLead(leads!.id, other.dataId)).toBeNull();

    let status = 200;
    for (let i = 0; i < 40 && status !== 429; i++) status = (await form(siteId, "name=Again", visitor)).status;
    expect(status).toBe(429);
  });

  it("bounds the public visit counter", async () => {
    const count = (path: string, ip = "198.51.100.9") => serve(`/api/analytics/${siteId}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ path }) });
    vi.mocked(putPageView).mockClear();
    expect((await count("/" + "p".repeat(2_000))).status).toBe(200);
    expect(vi.mocked(putPageView).mock.calls[0][0].path).toHaveLength(300);
    expect((await count("x".repeat(10_000))).status).toBe(413);
    let status = 200;
    for (let i = 0; i < 130 && status !== 429; i++) status = (await count("/")).status;
    expect(status).toBe(429);
    expect(vi.mocked(putPageView).mock.calls.length).toBeLessThanOrEqual(120);
    expect((await count("/", "198.51.100.10")).status).toBe(200);
  });
});

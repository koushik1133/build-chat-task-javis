/**
 * The Studio screens' own calls (`../api`) run against the real route handlers and a real local Postgres, with no AI
 * key. Skipped unless DB_INTEGRATION=1. STUDIO_PG_PORT points it at a throwaway server on another port.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "@/__integration__/setup";
import { collectBusinessData } from "@/lib/studio/business-data";
import { renderSite } from "@/lib/studio/render";
import * as api from "../api";
import { addSection, applyDirection, updateSection } from "../spec-edit";

vi.mock("@/lib/auth/scope", () => import("@/__integration__/setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("@/__integration__/setup").then((m) => m.supabaseMockFactory()));
vi.mock("@/lib/dynamodb", async (original) => ({ ...(await original<object>()), putPageView: vi.fn(async () => undefined), getPageViews: vi.fn(async () => []) }));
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

describeDb("AI Studio screens against the real routes", () => {
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg("studio");
    setScope(org);
    await sql(`INSERT INTO business_profile (user_id, company_name, industry, stage, team_size, product_desc, geography) VALUES ($1, 'Northside Studio', 'Hair salon', '', '', 'Haircuts and colour in the old town.', 'Old Town')`, [org.dataId]);
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => serve(url, init));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await sql(`DELETE FROM site_leads WHERE user_id = $1`, [org.dataId]).catch(() => undefined);
    await cleanupDataIds([org.dataId]);
  });

  it("create, edit, restyle, restore, chat, publish, receive a message and take offline", async () => {
    const data = await collectBusinessData(org.dataId);
    const { siteId, notice } = await api.generateSite({ artDirection: "salon", includeTeam: false });
    expect(notice).toBeTruthy();

    const first = await api.getSite(siteId);
    expect(first.spec?.brand.artDirection).toBe("salon");
    expect((await api.listSites()).map((s) => s.id)).toContain(siteId);

    const faq = addSection(first.spec!, data, "home", "faq")!;
    const edited = updateSection(applyDirection(faq.spec, data, "consultant"), "hero", { heading: "My own headline" });
    await api.saveSpec(siteId, edited);
    const saved = await api.getSite(siteId);
    expect(saved.spec?.brand.artDirection).toBe("consultant");
    expect(saved.html).toContain("My own headline");
    expect(renderSite(saved.spec!, data, { appOrigin: "http://localhost:3001", siteId, mode: "preview" })).toContain("My own headline");

    const versions = await api.getHistory(siteId);
    expect(versions.length).toBeGreaterThanOrEqual(2);
    await api.revertSite(siteId, versions[0].id);
    expect((await api.getSite(siteId)).spec?.brand.artDirection).toBe("salon");
    await api.revertSite(siteId, versions[versions.length - 1].id);

    const darker = await api.refineSite(siteId, "Make it darker");
    expect(darker.changed).toBe(true);
    const wording = await api.refineSite(siteId, "Make the wording warmer");
    expect(wording.changed).toBe(false);
    expect(wording.notice).toBeTruthy();

    const ideas = await api.suggestFeatures(siteId);
    expect(Array.isArray(ideas)).toBe(true);
    if (ideas[0]) expect((await api.refineSite(siteId, `Add a "${ideas[0].title}" section. ${ideas[0].why}`)).changed).toBe(true);
    expect(Array.isArray(await api.reviewSite(siteId))).toBe(true);

    const slug = `studio-${org.slug}`.slice(0, 40).replace(/-+$/, "");
    expect((await api.publishSite(siteId, slug)).slug).toBe(slug);
    expect((await api.getSite(siteId)).publishedSlug).toBe(slug);
    const page = await serve(`/w/${slug}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("sandbox");
    const html = await page.text();
    expect(html).toContain("My own headline");
    expect(html).toContain(`/api/leads/${siteId}`);

    const sent = await serve(`/api/leads/${siteId}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=Priya&email=priya%40example.test&message=Saturday%3F&website=" });
    expect(sent.status).toBe(200);
    const leads = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM site_leads WHERE site_id = $1`, [siteId]);
    expect(Number(leads?.n)).toBe(1);
    const shown = (await (await serve(`/api/build/sites/${siteId}/leads`)).json()) as { leads: Array<{ data: { name: string } }> };
    expect(shown.leads[0].data.name).toBe("Priya");

    await api.unpublishSite(siteId);
    expect((await serve(`/w/${slug}`)).status).toBe(404);
    await api.deleteSite(siteId);
    await expect(api.getSite(siteId)).rejects.toMatchObject({ status: 404 });
  });

  it("an older free-form site opens, edits, publishes, rebuilds and restores", async () => {
    const siteId = crypto.randomUUID();
    const old = "<!DOCTYPE html><html><head><title>Old</title></head><body><h1>Old words</h1><script>1</script></body></html>";
    await sql(`INSERT INTO sites (id, user_id, title, persona, html) VALUES ($1, $2, 'Old site', 'other', $3)`, [siteId, org.dataId, old]);
    await sql(`INSERT INTO site_revisions (site_id, user_id, source, html) VALUES ($1, $2, 'initial', $3)`, [siteId, org.dataId, old]);

    expect((await api.getSite(siteId)).spec).toBeNull();
    await api.saveHtml(siteId, old.replace("Old words", "New words"));
    expect((await api.getSite(siteId)).html).toContain("New words");
    await expect(api.refineSite(siteId, "Make it brighter")).rejects.toMatchObject({ code: "llm_not_configured" });

    const slug = `old-${org.slug}`;
    await api.publishSite(siteId, slug);
    const page = await serve(`/w/${slug}`);
    expect(page.headers.get("content-security-policy")).toContain("allow-scripts");
    expect(await page.text()).toContain("New words");

    await api.rebuildSite(siteId, "general");
    expect((await api.getSite(siteId)).spec?.brand.artDirection).toBe("general");
    // Visitors still see the old page until it is published again.
    expect(await (await serve(`/w/${slug}`)).text()).toContain("New words");

    const versions = await api.getHistory(siteId);
    await api.revertSite(siteId, versions[0].id);
    const back = await api.getSite(siteId);
    expect(back.spec).toBeNull();
    expect(back.html).toContain("Old words");
    await api.deleteSite(siteId);
  });
});

/** What one workspace can reach of another's through the parts of the platform every workspace shares. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));
vi.mock("@/lib/pinecone", () => ({ searchChunks: async () => [] }));
const messages = vi.hoisted(() => ({ putMessage: vi.fn(async () => undefined), getMessages: vi.fn(async () => []) }));
vi.mock("@/lib/dynamodb", () => messages);
const llm = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { chat = { completions: { create: llm.create } }; } }));

describeDb("shared platform flow", () => {
  let owner: TestOrg;
  let stranger: TestOrg;
  const sent = vi.fn(async () => Response.json({ success: true, id: "p1" }));

  beforeAll(async () => {
    owner = await createTestOrg("owner");
    stranger = await createTestOrg("stranger");
  });
  beforeEach(() => {
    vi.stubEnv("UPLOAD_POST_API_KEY", "shared-key");
    vi.stubEnv("GROQ_API_KEY", "k");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubGlobal("fetch", sent);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await cleanupDataIds([owner.dataId, stranger.dataId]);
  });

  it("publishes only through a profile the operator connected to that workspace", async () => {
    const connections = await import("@/app/api/integrations/route");
    const publish = await import("@/app/api/social/publish/route");
    const save = (profile: string, expected: number) =>
      api<{ integrations?: { upload_post_profile: string | null } }>(connections.PATCH, "/api/integrations", { method: "PATCH", json: { upload_post_profile: profile, slack_channel_name: "general" }, expect: expected });
    const due = (org: TestOrg) =>
      sql(`INSERT INTO social_posts (id, user_id, platform, caption, status, scheduled_at) VALUES ($1, $2, 'x', 'hi', 'scheduled', NOW() - INTERVAL '1 minute')`, [randomUUID(), org.dataId]);
    const brand = `brand-${randomUUID().slice(0, 8)}`;
    await sql(`INSERT INTO user_integrations (user_id, upload_post_profile) VALUES ($1, $2)`, [owner.dataId, brand]);

    setScope(stranger);
    await save(brand, 403);
    expect(await sqlOne(`SELECT 1 AS n FROM user_integrations WHERE user_id = $1`, [stranger.dataId])).toBeNull();

    setScope(owner);
    expect((await save(brand, 200)).body.integrations?.upload_post_profile).toBe(brand);
    await due(owner);
    expect((await api<{ published: number }>(publish.POST, "/api/social/publish", { method: "POST", expect: 200 })).body.published).toBe(1);
    expect(sent).toHaveBeenCalledTimes(1);

    // Typed by the wrong workspace before only the operator could set it: neither posts until that is put right.
    sent.mockClear();
    await sql(`INSERT INTO user_integrations (user_id, upload_post_profile) VALUES ($1, $2)`, [stranger.dataId, ` ${brand.toUpperCase()}`]);
    for (const org of [stranger, owner]) {
      setScope(org);
      await due(org);
      await api(publish.POST, "/api/social/publish", { method: "POST", expect: 409 });
    }
    expect(sent).not.toHaveBeenCalled();

    // The wrong workspace may give it up, but not take it back.
    setScope(stranger);
    expect((await save("", 200)).body.integrations?.upload_post_profile).toBeNull();
    await save(brand, 403);
    setScope(owner);
    expect((await api<{ published: number }>(publish.POST, "/api/social/publish", { method: "POST", expect: 200 })).body.published).toBe(1);
  });

  it("shows a feature request to other workspaces only once it is approved", async () => {
    const route = await import("@/app/api/feature-requests/route");
    type List = { requests: { id: string; is_mine: boolean }[] };
    const visible = async (id: string) => (await api<List>(route.GET, "/api/feature-requests", { expect: 200 })).body.requests.find((r) => r.id === id);
    const vote = (id: string, expected: number) => api(route.PATCH, "/api/feature-requests", { method: "PATCH", json: { id }, expect: expected });

    setScope(owner);
    const made = await api<{ request: { id: string } }>(route.POST, "/api/feature-requests", { method: "POST", json: { title: "Export for Acme Ltd", description: "Our client needs it" }, expect: 201 });
    const { id } = made.body.request;
    expect((await visible(id))?.is_mine).toBe(true);

    setScope(stranger);
    for (const status of ["open", "reviewing"]) {
      await sql(`UPDATE domain_feature_requests SET status = $2 WHERE id = $1`, [id, status]);
      expect(await visible(id)).toBeUndefined();
      await vote(id, 404);
    }
    await sql(`UPDATE domain_feature_requests SET status = 'planned' WHERE id = $1`, [id]);
    expect((await visible(id))?.is_mine).toBe(false);
    await vote(id, 200);

    // More popular requests than the list holds must not hide a workspace's own.
    const mine = randomUUID();
    const add = `INSERT INTO domain_feature_requests (id, user_id, domain, title, description, category, status, upvotes)`;
    await sql(`${add} VALUES ($1, $2, 'general', 'Mine', 'Mine', 'feature', 'open', 0)`, [mine, stranger.dataId]);
    await sql(`${add} SELECT gen_random_uuid()::text, $1, 'general', 'Popular', 'Popular', 'feature', 'planned', 50 FROM generate_series(1, 100)`, [owner.dataId]);
    const { requests } = (await api<List>(route.GET, "/api/feature-requests", { expect: 200 })).body;
    expect(requests).toHaveLength(100);
    expect(requests.at(-1)?.id).toBe(mine);
  });

  it("counts a copilot question towards the workspace's AI limit", async () => {
    const { POST } = await import("@/app/api/copilot/route");
    const { AI_RATE_LIMITS, assertAiRate } = await import("@/lib/llm/limits");
    const org = await createTestOrg("copilot-busy");
    try {
      setScope(org);
      llm.create.mockClear();
      for (let i = 0; i < AI_RATE_LIMITS[0].limit; i++) await assertAiRate(org.dataId);
      const refused = await api<{ code: string }>(POST, "/api/copilot", { method: "POST", json: { module: "crm", message: "hello" }, expect: 429 });
      expect(refused.body.code).toBe("rate_limited");
      expect(llm.create).not.toHaveBeenCalled();
    } finally {
      await cleanupDataIds([org.dataId]);
    }
  });

  it("counts writing a reply to an enquiry towards the workspace's AI limit", async () => {
    const { POST } = await import("@/app/api/leads/enrich/route");
    const { AI_RATE_LIMITS, assertAiRate } = await import("@/lib/llm/limits");
    const org = await createTestOrg("busy");
    const enrich = (expected: number) => api(POST, "/api/leads/enrich", { method: "POST", json: { leadId: randomUUID() }, expect: expected });
    try {
      setScope(org);
      await enrich(404);
      for (let i = 1; i < AI_RATE_LIMITS[0].limit; i++) await assertAiRate(org.dataId);
      await enrich(429);
    } finally {
      await cleanupDataIds([org.dataId]);
    }
  });

  it("streams a chat answer, charges it to the workspace, and saves nothing once the budget is spent", async () => {
    const { POST } = await import("@/app/api/chat/route");
    const send = () => POST(new Request("https://x.test/api/chat", { method: "POST", body: JSON.stringify({ message: "How is trade?" }) }));
    llm.create.mockImplementation(async (body: { stream?: boolean }) => {
      if (!body.stream) return { choices: [{ message: { content: '{"tasks":[]}' } }], usage: { prompt_tokens: 5, completion_tokens: 5 } };
      return (async function* () {
        yield { choices: [{ delta: { content: "Go" } }] };
        yield { choices: [{ delta: { content: "od." } }] };
        yield { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500 } };
      })();
    });
    setScope(owner);
    const res = await send();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Good.");
    expect(res.headers.get("X-Chat-Id")).toBeTruthy();
    // The answer, and picking out tasks from the message.
    await vi.waitFor(async () => expect(await sql(`SELECT id FROM ai_usage WHERE user_id = $1 AND feature = 'chat'`, [owner.dataId])).toHaveLength(2));
    expect(await sqlOne(`SELECT completion_tokens FROM ai_usage WHERE user_id = $1 AND prompt_tokens = 1000`, [owner.dataId])).toMatchObject({ completion_tokens: 500 });

    await sql(`INSERT INTO ai_budgets (user_id, monthly_cap_micros, hard_stop) VALUES ($1, 1, TRUE)`, [owner.dataId]);
    llm.create.mockClear();
    messages.putMessage.mockClear();
    expect((await send()).status).toBe(402);
    expect(llm.create).not.toHaveBeenCalled();
    expect(messages.putMessage).not.toHaveBeenCalled();
    expect(await sql(`SELECT id FROM chats WHERE user_id = $1`, [owner.dataId])).toHaveLength(1);
  });
});

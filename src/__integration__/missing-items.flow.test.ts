/** Editing or deleting something that is not there (removed by a colleague, or in another workspace) says so, and bad input is a 400. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type Handler, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("items that are not there", () => {
  let org: TestOrg, other: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg("missing");
    other = await createTestOrg("missing-other");
    setScope(org);
  });
  afterAll(async () => { await cleanupDataIds([org.dataId, other.dataId]); });

  it("contacts: unknown and foreign ids are 404, bad fields are 400 with words to show", async () => {
    const route = await import("@/app/api/crm/contacts/route");
    const url = "/api/crm/contacts";
    type Out = { contact?: { id: string; full_name: string; deal_value: string }; error?: string; detail?: string };
    const patch = (json: unknown, status: number) => api<Out>(route.PATCH, url, { method: "PATCH", json, expect: status });
    const remove = (id: string, status: number) => api<Out>(route.DELETE, `${url}?id=${id}`, { method: "DELETE", expect: status });
    const mine = (await api<Out>(route.POST, url, { json: { full_name: " Ana ", deal_value: "12.50" }, expect: 201 })).body.contact!;
    const theirs = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, full_name) VALUES ($1, $2, 'Theirs')`, [theirs, other.dataId]);

    for (const id of [randomUUID(), theirs, "abc"]) {
      expect((await patch({ id, full_name: "New" }, 404)).body.detail).toMatch(/no longer exists/);
      expect((await remove(id, 404)).body.error).toBe("not_found");
    }
    expect(await sqlOne(`SELECT full_name FROM crm_contacts WHERE id = $1`, [theirs])).toEqual({ full_name: "Theirs" });

    for (const bad of [{ full_name: "  " }, { full_name: null }, { full_name: 5 }, { deal_value: "lots" }, { deal_value: 1e12 }, { lifecycle: null }, { last_contact: "soon" }]) {
      expect((await patch({ id: mine.id, ...bad }, 400)).body.detail).toBeTruthy();
      expect((await api<Out>(route.POST, url, { json: { full_name: "Ok", ...bad }, expect: 400 })).body.detail).toBeTruthy();
    }
    for (const text of ["{nope", "[]", "null"]) {
      await api(route.PATCH, url, { method: "PATCH", text, expect: 400 });
      await api(route.POST, url, { method: "POST", text, expect: 400 });
    }
    // The edit form sends a saved value back as the text it came as.
    const saved = await patch({ id: mine.id, full_name: " Ana B ", deal_value: mine.deal_value, last_contact: "2026-01-05" }, 200);
    expect(saved.body.contact).toMatchObject({ full_name: "Ana B", deal_value: "12.50" });
    await remove(mine.id, 200);
    await remove(mine.id, 404);
  });

  it("every other edit screen answers 404 for an item that is gone", async () => {
    const cases: Array<{ load: () => Promise<Record<string, unknown>>; method: "PATCH" | "POST"; url: string; body: object; inPath?: boolean }> = [
      { load: () => import("@/app/api/agency/clients/route"), method: "PATCH", url: "/api/agency/clients", body: { company_name: "X" } },
      { load: () => import("@/app/api/agency/projects/route"), method: "PATCH", url: "/api/agency/projects", body: { title: "X" } },
      { load: () => import("@/app/api/social/brands/route"), method: "PATCH", url: "/api/social/brands", body: { name: "X" } },
      { load: () => import("@/app/api/social/posts/[id]/route"), method: "PATCH", url: "/api/social/posts", body: { caption: "X" }, inPath: true },
      { load: () => import("@/app/api/domains/business/route"), method: "POST", url: "/api/domains/business", body: { action: "update_stage", stage: "contacted" } },
      { load: () => import("@/app/api/strategy/route"), method: "PATCH", url: "/api/strategy", body: { title: "X", content: "Y" } },
      { load: () => import("@/app/api/strategy/[id]/route"), method: "PATCH", url: "/api/strategy", body: { title: "X", content: "Y" }, inPath: true },
    ];
    for (const c of cases) {
      const handler = (await c.load())[c.method] as Handler;
      for (const id of [randomUUID(), "abc"]) {
        const r = await api(handler, c.inPath ? `${c.url}/${id}` : c.url, { method: c.method, json: c.inPath ? c.body : { id, ...c.body }, params: c.inPath ? { id } : {} });
        expect(r.status, `${c.method} ${c.url} ${id}`).toBe(404);
      }
    }
    expect(await sql(`SELECT id FROM strategy_versions WHERE user_id = $1`, [org.dataId])).toHaveLength(0);
  });

  it("strategies: both routes check the edit and save it with a version", async () => {
    const list = await import("@/app/api/strategy/route");
    const one = await import("@/app/api/strategy/[id]/route");
    const id = randomUUID();
    await sql(`INSERT INTO strategies (id, user_id, title, content) VALUES ($1, $2, 'Plan', 'Old')`, [id, org.dataId]);
    const viaList = (json: object, status: number) => api<{ proposal?: Record<string, unknown> }>(list.PATCH, "/api/strategy", { method: "PATCH", json: { id, ...json }, expect: status });
    const viaOne = (json: object, status: number) => api<{ proposal?: Record<string, unknown> }>(one.PATCH, `/api/strategy/${id}`, { method: "PATCH", json, params: { id }, expect: status });
    for (const edit of [viaList, viaOne]) {
      await edit({ status: "foo" }, 400);
      await edit({ title: 5 }, 400);
      await edit({ content: null }, 400);
    }
    expect((await viaList({ status: "published" }, 200)).body.proposal).toMatchObject({ title: "Plan", content: "Old", status: "published" });
    expect((await viaOne({ title: " Plan B ", content: "" }, 200)).body.proposal).toMatchObject({ title: "Plan B", content: "", status: "published" });
    expect(await sql(`SELECT content FROM strategy_versions WHERE strategy_id = $1`, [id])).toEqual([{ content: "" }]);
  });
});

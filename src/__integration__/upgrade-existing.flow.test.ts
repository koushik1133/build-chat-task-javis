/**
 * Upgrading a database that is in use: it starts with the base schema only (aws/schema.sql), takes an enquiry and a
 * signed-in visit before and during the upgrade, and must lose neither.
 * Opt-in, needs its own EMPTY database: MIGRATE_FRESH=1 DB_NAME=<empty db> DB_INTEGRATION=1 vitest run src/__integration__/upgrade-existing.flow.test.ts
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { query, queryOne } from "@/lib/dsql";
import { loadStatementEntries, runPendingMigrations } from "@/lib/db/migrate";

const who = vi.hoisted(() => ({ id: "u-early" }));
vi.mock("@/lib/supabase/server", () => ({ requireUser: vi.fn(async () => ({ user: { id: who.id, email: "ann@example.test" } })) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/lead-enrichment", () => ({ enrichLead: vi.fn(async () => null) }));

const enabled = process.env.MIGRATE_FRESH === "1" && process.env.DB_INTEGRATION === "1";
const local = (sql: string) => sql.replace(/INDEX\s+ASYNC/i, "INDEX");
const SITE = randomUUID();
const OWNER = "u-owner";

async function send(name: string) {
  const { POST } = await import("@/app/api/leads/[siteId]/route");
  const req = new Request(`https://x.test/api/leads/${SITE}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
  return (await POST(req, { params: Promise.resolve({ siteId: SITE }) })).status;
}
const lead = (name: string) => queryOne<{ user_id: string | null; status: string | null }>("SELECT * FROM site_leads WHERE data LIKE $1", [`%${name}%`]);

describe.skipIf(!enabled)("upgrading a database that is in use", () => {
  beforeAll(async () => {
    for (const e of loadStatementEntries()) if (e.base) await query(local(e.sql));
    await query("INSERT INTO sites (id, user_id, title, html) VALUES ($1, $2, 'Shop', '<p>')", [SITE, OWNER]);
  });

  it("keeps an enquiry on the old schema, and at every step of gaining the new columns", async () => {
    expect(await send("Oldest")).toBe(200);
    await query("ALTER TABLE site_leads ADD COLUMN IF NOT EXISTS user_id TEXT");
    expect(await send("Middle")).toBe(200);
    expect((await lead("Middle"))?.user_id).toBe(OWNER);
    await query("ALTER TABLE sites ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ");
    await query("UPDATE sites SET deleted_at = NOW()");
    expect(await send("Deleted")).toBe(404);
    await query("UPDATE sites SET deleted_at = NULL");
    await query(`INSERT INTO site_leads (site_id, data) SELECT $1, '{"name":"bulk"}' FROM generate_series(1, 2500)`, [SITE]);
  });

  it("repairs the owner of a workspace that was made before there was a table for members", async () => {
    const { requireScope, loadUserOrgs } = await import("@/lib/auth/scope");
    const create = loadStatementEntries().find((e) => /^CREATE TABLE IF NOT EXISTS organizations\b/.test(e.sql))!;
    await query(create.sql);
    await expect(requireScope()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await queryOne("SELECT id FROM organizations WHERE owner_user_id = 'u-early'")).not.toBeNull();

    // As the hosted database is upgraded: a limited time per call, called until nothing remains.
    let run = await runPendingMigrations({ budgetMs: 2000 });
    for (let i = 0; i < 100 && run.remaining && !run.failed.length; i++) run = await runPendingMigrations({ budgetMs: 2000 });
    expect(run).toMatchObject({ failed: [], remaining: 0, building: 0 });

    expect((await requireScope()).role).toBe("owner");
    await requireScope();
    expect((await loadUserOrgs("u-early")).map((o) => o.role)).toEqual(["owner"]);
  }, 600_000);

  it("gives every older enquiry its owner and status, however many there are", async () => {
    expect(await queryOne("SELECT COUNT(*)::int AS n FROM site_leads WHERE user_id IS NULL OR status IS NULL")).toEqual({ n: 0 });
    expect(await lead("Oldest")).toMatchObject({ user_id: OWNER, status: "new" });
    // The app before this version saves one more; the next upgrade call fills it in.
    await query(`INSERT INTO site_leads (site_id, data) VALUES ($1, '{"name":"Straggler"}')`, [SITE]);
    expect(await runPendingMigrations()).toMatchObject({ applied: 0, failed: [], remaining: 0 });
    expect((await lead("Straggler"))?.user_id).toBe(OWNER);
  });

  it("does not make the base indexes twice", async () => {
    const twice = await query("SELECT tablename, regexp_replace(indexdef, '^.* ON ', '') AS def, COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('sites', 'site_leads', 'chats', 'tasks', 'files') GROUP BY 1, 2 HAVING COUNT(*) > 1");
    expect(twice).toEqual([]);
  });

  it("makes one workspace for requests that arrive together, with or without the unique index", async () => {
    const { requireScope, loadUserOrgs } = await import("@/lib/auth/scope");
    for (const [round, drop] of [false, false, false, true].entries()) {
      if (drop) await query("DROP INDEX idx_organizations_owner");
      who.id = `u-new-${round}`;
      const all = await Promise.all(Array.from({ length: 8 }, () => requireScope()));
      expect(new Set(all.map((s) => s.orgId)).size).toBe(1);
      expect(await loadUserOrgs(who.id)).toHaveLength(1);
      expect(await query("SELECT id FROM memberships WHERE user_id = $1", [who.id])).toHaveLength(1);
    }
  });

  it("finds another address when a workspace already has the short one", async () => {
    const { ensurePersonalOrg } = await import("@/lib/auth/scope");
    const first = await ensurePersonalOrg("u-slug", "sam@example.test");
    await query("UPDATE organizations SET id = 'other', owner_user_id = 'someone-else' WHERE id = $1", [first.id]);
    await query("DELETE FROM memberships WHERE user_id = 'u-slug'");
    const second = await ensurePersonalOrg("u-slug", "sam@example.test");
    expect(second).toMatchObject({ owner_user_id: "u-slug", slug: `sam-${second.id}` });
  });
});

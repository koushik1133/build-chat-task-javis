/** A website enquiry is kept whatever state the database is in: not upgraded, half upgraded, or being upgraded. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ missing: [] as string[], conflicts: 0, stored: [] as Array<{ sql: string; params: unknown[] }> }));
vi.mock("@/lib/dsql", async (original) => ({
  ...(await original<typeof import("@/lib/dsql")>()),
  queryOne: vi.fn(async (sql: string, params: unknown[]) => {
    const gone = db.missing.find((c) => new RegExp(`\\b${c}\\b`).test(sql.replace(/^SELECT user_id/, "SELECT owner")));
    if (gone) throw Object.assign(new Error(`column "${gone}" does not exist`), { code: "42703" });
    if (sql.includes("FROM sites")) return { user_id: "org1" };
    if (db.conflicts-- > 0) throw Object.assign(new Error("schema has been updated by another transaction (OC001)"), { code: "40001", cause: { code: "40001" } });
    db.stored.push({ sql, params });
    return { id: "lead1" };
  }),
}));
vi.mock("@/lib/lead-enrichment", () => ({ enrichLead: vi.fn(async () => null) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/leads/notify", () => ({ notifyNewEnquiry: vi.fn(async () => undefined) }));
vi.mock("@/lib/cors", () => ({ siteAllowedOrigins: vi.fn(async () => []), corsHeadersFor: () => ({}), corsPreflight: () => new Response(null) }));

import { POST } from "@/app/api/leads/[siteId]/route";

const SITE = "11111111-1111-4111-8111-111111111111";
const send = async () =>
  (await POST(new Request(`https://x.test/api/leads/${SITE}`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"name":"Ann"}' }), { params: Promise.resolve({ siteId: SITE }) })).status;

beforeEach(() => {
  db.missing = [];
  db.conflicts = 0;
  db.stored = [];
});

describe("saving an enquiry", () => {
  it.each([
    [[], "(site_id, user_id, data, status)"],
    [["status", "spec"], "(site_id, user_id, data)"],
    [["user_id", "status", "spec", "deleted_at"], "(site_id, data)"],
  ])("without the columns %j it still stores %s", async (missing, columns) => {
    db.missing = missing;
    expect(await send()).toBe(200);
    expect(db.stored).toHaveLength(1);
    expect(db.stored[0].sql).toContain(columns);
    expect(db.stored[0].params).toContain('{"name":"Ann"}');
  });

  it("tries again when an upgrade changes the table at that moment", async () => {
    db.conflicts = 2;
    expect(await send()).toBe(200);
    expect(db.stored).toHaveLength(1);
  });
});

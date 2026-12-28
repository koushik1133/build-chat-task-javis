/** New enquiries are announced, a form answer becomes a customer, quote or booking in one click, and pickers stay in their workspace. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const DEF = {
  title: "Ask us",
  steps: [{ title: "About you", fields: [
    { key: "full_name", type: "text", label: "Name", required: true, contact_role: "full_name" },
    { key: "email", type: "email", label: "Email" },
    { key: "need", type: "textarea", label: "What do you need?" },
  ] }],
};

interface Converted { created: boolean; contact: { id: string; lifecycle: string }; href: string; quote?: { number: string }; booking?: { id: string }; submission: { status: string; contact_id: string } }

describeDb("enquiries and pickers", () => {
  let A: TestOrg;
  let B: TestOrg;
  let formId = "";

  /** An answer as the public form stores it, without its contact (a name-only answer has none). */
  async function answer(answers: Record<string, string>, status = "new") {
    const id = randomUUID();
    await sql(`INSERT INTO form_submissions (id, user_id, form_id, submit_key, contact_id, contact_created, email, answers, utm, status) VALUES ($1, $2, $3, $4, NULL, FALSE, $5, $6, '{}', $7)`, [id, A.dataId, formId, randomUUID(), answers.email ?? null, JSON.stringify(answers), status]);
    return id;
  }
  const convert = async (id: string, json: Record<string, unknown>, expectStatus: number | number[]) => {
    const r = await import("@/app/api/forms/submissions/[id]/convert/route");
    return (await api<Converted>(r.POST, `/api/forms/submissions/${id}/convert`, { method: "POST", json, params: { id }, expect: expectStatus })).body;
  };
  const contacts = async (name: string) => Number((await sqlOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM crm_contacts WHERE user_id = $1 AND full_name = $2`, [A.dataId, name]))?.n ?? 0);

  beforeAll(async () => {
    A = await createTestOrg("enqA");
    B = await createTestOrg("enqB");
    setScope(A);
    const forms = await import("@/app/api/forms/route");
    formId = (await api<{ form: { id: string } }>(forms.POST, "/api/forms", { json: { name: "Ask us", definition: DEF }, expect: 201 })).body.form.id;
  });
  afterAll(async () => {
    setScope(null);
    await cleanupDataIds([A.dataId, B.dataId]);
  });

  it("a website enquiry raises a notification that opens it", async () => {
    const siteId = randomUUID();
    await sql(`INSERT INTO sites (id, user_id, title, spec) VALUES ($1, $2, 'Shop', '{}')`, [siteId, A.dataId]);
    const lead = await import("@/app/api/leads/[siteId]/route");
    await api(lead.POST, `/api/leads/${siteId}`, { json: { name: "Nia Web", email: "nia@example.test", message: "Hello" }, params: { siteId }, expect: 200 });
    const row = await sqlOne<{ id: string }>(`SELECT id::text AS id FROM site_leads WHERE user_id = $1`, [A.dataId]);
    const note = await sqlOne<{ subject: string; body: string; data: string }>(`SELECT subject, body, data FROM notification_outbox WHERE user_id = $1 AND channel = 'in_app' AND subject = 'New website enquiry'`, [A.dataId]);
    expect(note?.body).toBe("Nia Web sent a message.");
    expect(JSON.stringify(note?.data)).toContain(`/leads?lead=${row?.id}`);
  });

  it("one click makes one customer from a form answer, then a quote and a booking", async () => {
    const id = await answer({ full_name: "Omar Form", email: "omar@example.test", need: "Two shelves" });
    const first = await convert(id, { to: "customer" }, 201);
    expect(first).toMatchObject({ created: true, contact: { lifecycle: "customer" }, submission: { status: "reviewed" } });
    const again = await convert(id, { to: "customer" }, 200);
    expect(again.contact.id).toBe(first.contact.id);
    expect(await contacts("Omar Form")).toBe(1);

    const quoted = await convert(id, { to: "quote" }, 200);
    const q = await sqlOne<{ contact_id: string; notes: string }>(`SELECT contact_id, notes FROM quotes WHERE user_id = $1 AND number = $2`, [A.dataId, quoted.quote!.number]);
    expect(q).toEqual({ contact_id: first.contact.id, notes: "Two shelves" });

    const start = new Date(Date.now() + 5 * 86_400_000);
    start.setUTCHours(10, 0, 0, 0);
    const booked = await convert(id, { to: "booking", booking: { startsAt: start.toISOString() } }, 200);
    expect((await sqlOne<{ contact_id: string }>(`SELECT contact_id FROM bookings WHERE id = $1`, [booked.booking!.id]))?.contact_id).toBe(first.contact.id);
  });

  it("a name alone still makes one record; spam, strangers and missing rights are refused", async () => {
    const id = await answer({ full_name: "Solo Name" });
    const first = await convert(id, { to: "customer" }, 201);
    expect((await convert(id, { to: "customer" }, 200)).contact.id).toBe(first.contact.id);
    expect(await contacts("Solo Name")).toBe(1);

    await convert(await answer({ full_name: "Spam Sam" }, "spam"), { to: "customer" }, 409);
    await convert(await answer({ need: "no details" }), { to: "customer" }, 400);
    await convert(id, { to: "booking" }, 400);
    setScope(A, { can: (area) => area === "crm" });
    await convert(id, { to: "quote" }, 403);
    setScope(B);
    await convert(id, { to: "customer" }, 404);
    setScope(A);
    expect(await contacts("Spam Sam")).toBe(0);
  });

  it("every picker answers, only with this workspace's things", async () => {
    const { LOOKUP_KINDS } = await import("@/lib/lookup/kinds");
    const { lookupItems } = await import("@/lib/lookup/store");
    // Each query runs against the real tables, so a wrong column shows here.
    for (const kind of LOOKUP_KINDS) {
      await expect(lookupItems(A.dataId, kind, { q: "a" }), kind).resolves.toBeInstanceOf(Array);
      await expect(lookupItems(A.dataId, kind, { ids: ["nothing"] }), kind).resolves.toEqual([]);
    }
    const lookup = await import("@/app/api/lookup/route");
    type Items = { items: Array<{ id: string; title: string }> };
    const found = await api<Items>(lookup.GET, "/api/lookup", { query: { kind: "contact", q: "omar" }, expect: 200 });
    expect(found.body.items.map((i) => i.title)).toEqual(["Omar Form"]);
    const quotes = await api<Items>(lookup.GET, "/api/lookup", { query: { kind: "quote", q: "omar" }, expect: 200 });
    expect(quotes.body.items).toHaveLength(1);
    setScope(B);
    const theirs = await api<Items>(lookup.GET, "/api/lookup", { query: { kind: "contact", ids: found.body.items[0].id }, expect: 200 });
    expect(theirs.body.items).toEqual([]);
    setScope(B, { can: () => false });
    await api(lookup.GET, "/api/lookup", { query: { kind: "invoice" }, expect: 403 });
    setScope(null);
    await api(lookup.GET, "/api/lookup", { query: { kind: "contact" }, expect: 401 });
    setScope(A);
    await api(lookup.GET, "/api/lookup", { query: { kind: "passwords" }, expect: 400 });
  });
});

/** Review findings: erasure of seats, waitlists, tickets and orders; consent typed by a stranger; invite claims; names on pay links. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("account and privacy review", () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg("review14 accounts");
    setScope(org);
  });
  afterAll(async () => cleanupDataIds([org.dataId]));

  async function contact(email: string, phone: string | null = null): Promise<string> {
    const id = randomUUID();
    await sql(`INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle) VALUES ($1, $2, 'general', 'Grace Hopper', $3, $4, '[]', 'customer')`, [id, org.dataId, email, phone]);
    return id;
  }

  for (const mode of ["anonymize", "delete"] as const) {
    it(`erases class seats, waitlists, confirmations, tickets and orders (${mode})`, async () => {
      const email = `grace-${mode}-${randomUUID().slice(0, 8)}@example.test`;
      const id = await contact(email, "+1 555 010 0199");
      const session = randomUUID();
      await sql(`INSERT INTO class_bookings (id, user_id, session_id, contact_id, name, email, phone, status, cancel_token_hash, source, created_at, updated_at) VALUES ($1, $2, $3, $4, 'Grace', $5, '1', 'booked', 'h', 'public', NOW(), NOW())`, [randomUUID(), org.dataId, session, id, email]);
      // Booked with the same address before there was a contact.
      const loose = randomUUID();
      await sql(`INSERT INTO class_bookings (id, user_id, session_id, name, email, status, source, created_at, updated_at) VALUES ($1, $2, $3, 'Grace', $4, 'booked', 'public', NOW(), NOW())`, [loose, org.dataId, session, email.toUpperCase()]);
      await sql(`INSERT INTO waitlist_entries (id, user_id, session_id, name, email, position, status, created_at, updated_at) VALUES ($1, $2, $3, 'Grace', $4, 1, 'waiting', NOW(), NOW())`, [randomUUID(), org.dataId, session, email]);
      await sql(`INSERT INTO class_confirmations (id, user_id, session_id, kind, name, email, token_hash, status, expires_at, created_at) VALUES ($1, $2, $3, 'seat', 'Grace', $4, $5, 'pending', NOW(), NOW())`, [randomUUID(), org.dataId, session, email, randomUUID()]);
      const order = randomUUID();
      await sql(`INSERT INTO orders (id, user_id, number, status, customer_name, customer_email, customer_phone, shipping_address, items, subtotal_minor, tax_minor, shipping_minor, total_minor, currency, consent_marketing, created_at, updated_at) VALUES ($1, $2, $3, 'paid', 'Grace', $4, '1', '{"line1":"1 Navy Way"}', '[]', 100, 0, 0, 100, 'USD', FALSE, NOW(), NOW())`, [order, org.dataId, `R-${order.slice(0, 6)}`, email]);
      await sql(`INSERT INTO rest_waitlist (id, user_id, name, phone, party) VALUES ($1, $2, 'Grace', '+15550100199', 2)`, [randomUUID(), org.dataId]);

      const { buildSubjectExport, eraseSubject } = await import("@/lib/privacy/dsr");
      const bundle = await buildSubjectExport(org.dataId, { kind: "contact", id });
      const visits = bundle.visits as Record<string, unknown[]>;
      expect(visits.class_bookings).toHaveLength(2);
      expect(visits.waitlist_entries).toHaveLength(1);
      expect(visits.orders).toHaveLength(1);

      await eraseSubject(org.dataId, { kind: "contact", id }, { mode });
      const seats = await sql<{ name: string; email: string | null; phone: string | null; contact_id: string | null; cancel_token_hash: string | null; status: string }>(`SELECT name, email, phone, contact_id, cancel_token_hash, status FROM class_bookings WHERE user_id = $1 AND session_id = $2`, [org.dataId, session]);
      expect(seats).toHaveLength(2);
      for (const s of seats) expect(s).toEqual({ name: "Erased customer", email: null, phone: null, contact_id: null, cancel_token_hash: null, status: "booked" });
      expect(await sql(`SELECT id FROM waitlist_entries WHERE user_id = $1 AND session_id = $2`, [org.dataId, session])).toHaveLength(0);
      expect(await sql(`SELECT id FROM class_confirmations WHERE user_id = $1 AND session_id = $2`, [org.dataId, session])).toHaveLength(0);
      expect(await sqlOne(`SELECT customer_name, customer_email, customer_phone, shipping_address, total_minor::int AS total FROM orders WHERE id = $1`, [order])).toEqual({ customer_name: "Erased customer", customer_email: "", customer_phone: null, shipping_address: null, total: 100 });
      expect(await sql(`SELECT id FROM rest_waitlist WHERE user_id = $1 AND phone IS NOT NULL`, [org.dataId])).toHaveLength(0);
      expect(await sql(`SELECT id FROM crm_contacts WHERE id = $1`, [id])).toHaveLength(mode === "delete" ? 0 : 1);
    });
  }

  it("a rental application typed with a known address leaves that person's consent alone", async () => {
    const email = `known-${randomUUID().slice(0, 8)}@example.test`;
    const id = await contact(email);
    const { recordConsent, listConsents } = await import("@/lib/privacy/consent").then((m) => ({ recordConsent: m.recordConsent, listConsents: async () => sql(`SELECT status FROM consent_records WHERE user_id = $1 AND subject_id = $2 ORDER BY created_at`, [org.dataId, id]) }));
    await recordConsent(org.dataId, { kind: "contact", id }, "transactional", "withdrawn", "manual", { text: "x" });
    const { submitApplication } = await import("@/lib/property/leasing");
    const unit = { id: randomUUID(), name: "1A", property_name: "House" } as Parameters<typeof submitApplication>[1];
    const body = { kind: "enquiry" as const, full_name: "Somebody Else", consent: true as const, phone: null, message: null, move_in_date: null, household_size: null, employment: null, income_minor: null };
    const r = await submitApplication(org.dataId, unit, { ...body, email }, { ip: null, ua: null });
    expect(r.contactId).toBe(id);
    expect(await listConsents()).toEqual([{ status: "withdrawn" }]);
    const fresh = await submitApplication(org.dataId, unit, { ...body, email: `new-${email}` }, { ip: null, ua: null });
    expect(await sql(`SELECT status FROM consent_records WHERE user_id = $1 AND subject_id = $2`, [org.dataId, fresh.contactId])).toEqual([{ status: "granted" }]);
  });

  it("applicants' papers and income are for people who can decide", async () => {
    const id = randomUUID();
    const prop = randomUUID();
    const unit = randomUUID();
    await sql(`INSERT INTO prop_properties (id, user_id, name, kind, currency, timezone, status) VALUES ($1, $2, 'House', 'residential', 'USD', 'UTC', 'active')`, [prop, org.dataId]);
    await sql(`INSERT INTO prop_units (id, user_id, property_id, name, slug, status, currency) VALUES ($1, $2, $3, '1A', $4, 'active', 'USD')`, [unit, org.dataId, prop, unit.slice(0, 8)]);
    await sql(`INSERT INTO prop_applications (id, user_id, unit_id, kind, status, full_name, email, employment, income_minor) VALUES ($1, $2, $3, 'application', 'new', 'A', 'a@example.test', 'Nurse', 500000)`, [id, org.dataId, unit]);
    const files = await import("@/app/api/attachments/route");
    const apps = await import("@/app/api/property/applications/route");
    const ask = () => files.GET(req(`/api/attachments?entity_kind=property_application&entity_id=${id}`, {}));
    const list = async () => ((await (await apps.GET(req("/api/property/applications", {}))).json()) as { applications: Array<{ id: string; income_minor: number | null; employment: string | null }> }).applications.find((a) => a.id === id);
    setScope(org, { role: "viewer" });
    expect((await ask()).status).toBe(403);
    expect(await list()).toMatchObject({ income_minor: null, employment: null });
    setScope(org, { role: "manager" });
    expect((await ask()).status).toBe(200);
    expect(await list()).toMatchObject({ income_minor: 500000, employment: "Nurse" });
    setScope(org);
  });

  it("a pay link never names the customer on file", async () => {
    const id = await contact(`payer-${randomUUID().slice(0, 8)}@example.test`);
    const { createInvoice, createPayLink } = await import("@/lib/money/invoices");
    const inv = await createInvoice(org.dataId, { contact_id: id, currency: "USD", items: [{ description: "Stay", qty: 1, unit_minor: 1000, tax_rate_bp: 0 }], due_at: null });
    const link = await createPayLink(org.dataId, inv.id);
    const { GET } = await import("@/app/api/p/pay/[token]/route");
    const res = await GET(req("/x", {}), { params: Promise.resolve({ token: link.token }) });
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain("Grace");
  });

  it("one invite link admits one person, even when two open it at once", async () => {
    const token = randomBytes(32).toString("hex");
    await sql(`INSERT INTO memberships (id, org_id, role, status, invited_email, invite_token_hash, created_at) VALUES ($1, $2, 'member', 'invited', 'i@example.test', $3, NOW())`, [randomUUID(), org.orgId, createHash("sha256").update(token).digest("hex")]);
    const { POST } = await import("@/app/api/team/accept/route");
    const people = Array.from({ length: 4 }, () => `rev14-${randomUUID()}`);
    const res: number[] = [];
    await Promise.all(people.map(async (userId) => {
      setScope(org, { userId });
      res.push((await POST(req("/x", { method: "POST", json: { token } }))).status);
    }));
    setScope(org);
    expect(res.filter((s) => s === 200)).toHaveLength(1);
    await sql(`DELETE FROM memberships WHERE org_id = $1 AND user_id LIKE 'rev14-%'`, [org.orgId]);
    void api;
  });
});

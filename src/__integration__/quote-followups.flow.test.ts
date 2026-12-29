/** Follow-ups on unanswered quotes, and account statements by email, against a real database. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("quote follow-ups and statements", () => {
  let org: TestOrg;
  let other: TestOrg;
  let contactId = "";
  let quoteId = "";
  const email = "followup-client@example.test";
  const mails = (kind: string) => sql<{ recipient: string; body: string }>(`SELECT recipient, body FROM notification_outbox WHERE user_id = $1 AND data LIKE $2`, [org.dataId, `%"kind":"${kind}"%`]);
  const sentDaysAgo = (d: number) => sql(`UPDATE quotes SET last_sent_at = NOW() - ($2 || ' days')::interval WHERE id = $1`, [quoteId, String(d)]);
  const quoteRow = () => sqlOne<{ status: string; followup_count: number | null }>(`SELECT status, followup_count FROM quotes WHERE id = $1`, [quoteId]);

  beforeAll(async () => {
    org = await createTestOrg("quote-followups");
    other = await createTestOrg("quote-followups-other");
    setScope(org);
    const contacts = await import("@/app/api/crm/contacts/route");
    contactId = (await api<{ contact: { id: string } }>(contacts.POST, "/api/crm/contacts", { json: { full_name: "Fay Client", email }, expect: 201 })).body.contact.id;
    const quotes = await import("@/app/api/quotes/route");
    quoteId = (await api<{ quote: { id: string } }>(quotes.POST, "/api/quotes", { json: { contact_id: contactId, currency: "USD", items: [{ description: "Work", qty: 1, unit_minor: 5000 }] }, expect: 201 })).body.quote.id;
    const send = await import("@/app/api/quotes/[id]/send/route");
    await api(send.POST, `/api/quotes/${quoteId}/send`, { json: {}, params: { id: quoteId }, expect: 200 });
  });
  afterAll(async () => { await cleanupDataIds([org.dataId, other.dataId]); });

  it("sends nothing until the workspace turns it on, then each step once", async () => {
    const { sendQuoteFollowups } = await import("@/lib/money/quote-followups");
    await sentDaysAgo(3.5);
    await sendQuoteFollowups();
    expect(await mails("quote_followup")).toHaveLength(0);

    const settings = await import("@/app/api/billing/settings/route");
    await api(settings.PATCH, "/api/billing/settings", { method: "PATCH", json: { quote_followups_enabled: true, quote_followup_days: [3, 7] }, expect: 200 });
    await Promise.all([sendQuoteFollowups(), sendQuoteFollowups()]);
    const first = await mails("quote_followup");
    expect(first).toHaveLength(1);
    expect(first[0].recipient).toBe(email);
    expect(first[0].body).toContain("/p/q/");
    expect(Number((await quoteRow())?.followup_count)).toBe(1);

    await sentDaysAgo(7.5);
    await sendQuoteFollowups();
    expect(await mails("quote_followup")).toHaveLength(1); // less than 20 hours after the last one
    await sql(`UPDATE quotes SET last_followup_at = NOW() - INTERVAL '4 days' WHERE id = $1`, [quoteId]);
    await sendQuoteFollowups();
    expect(await mails("quote_followup")).toHaveLength(2);
  });

  it("starts over when an expired quote is sent again, and can be stopped", async () => {
    const { sendQuoteFollowups } = await import("@/lib/money/quote-followups");
    await sql(`UPDATE quotes SET status = 'expired', valid_until = NOW() + INTERVAL '20 days' WHERE id = $1`, [quoteId]);
    const send = await import("@/app/api/quotes/[id]/send/route");
    await api(send.POST, `/api/quotes/${quoteId}/send`, { json: {}, params: { id: quoteId }, expect: 200 });
    expect(await quoteRow()).toMatchObject({ status: "sent", followup_count: 0 });

    const stop = await import("@/app/api/quotes/[id]/followups/route");
    setScope(other);
    await api(stop.POST, `/api/quotes/${quoteId}/followups`, { json: { stopped: true }, params: { id: quoteId }, expect: 404 });
    setScope(org, { role: "member" });
    await api(stop.POST, `/api/quotes/${quoteId}/followups`, { json: { stopped: true }, params: { id: quoteId }, expect: 403 });
    setScope(org);
    await api(stop.POST, `/api/quotes/${quoteId}/followups`, { json: { stopped: true }, params: { id: quoteId }, expect: 200 });
    await sentDaysAgo(3.5);
    await sendQuoteFollowups();
    expect(await mails("quote_followup")).toHaveLength(2);
    await api(stop.POST, `/api/quotes/${quoteId}/followups`, { json: { stopped: false }, params: { id: quoteId }, expect: 200 });
    const { createInvoiceFromQuote } = await import("@/lib/money/invoices");
    const inv = await createInvoiceFromQuote(org.dataId, quoteId);
    await sendQuoteFollowups();
    expect(await mails("quote_followup")).toHaveLength(2); // invoiced without an answer: nothing left to ask
    await sql(`DELETE FROM invoices WHERE id = $1`, [inv.id]);
    await sql(`UPDATE quotes SET status = 'declined' WHERE id = $1`, [quoteId]);
    await sendQuoteFollowups();
    expect(await mails("quote_followup")).toHaveLength(2);
  });

  it("lists who owes per currency and emails each customer once", async () => {
    const invoices = await import("@/app/api/invoices/route");
    const send = await import("@/app/api/invoices/[id]/send/route");
    for (const currency of ["USD", "USD", "EUR"]) {
      const inv = (await api<{ invoice: { id: string } }>(invoices.POST, "/api/invoices", { json: { contact_id: contactId, currency, items: [{ description: "Work", qty: 1, unit_minor: 1000 }] }, expect: 201 })).body.invoice.id;
      await api(send.POST, `/api/invoices/${inv}/send`, { json: {}, params: { id: inv }, expect: 200 });
    }
    await api(invoices.POST, "/api/invoices", { json: { contact_id: contactId, currency: "USD", items: [{ description: "Draft", qty: 1, unit_minor: 9999 }] }, expect: 201 });

    const st = await import("@/app/api/billing/statements/route");
    const list = await api<{ customers: Array<{ contact_id: string; blocked: string | null; owed: Array<{ currency: string; owed_minor: number; invoices: number }> }> }>(st.GET, "/api/billing/statements", { expect: 200 });
    expect(list.body.customers).toHaveLength(1);
    expect(list.body.customers[0].owed).toMatchObject([{ currency: "EUR", owed_minor: 1000, invoices: 1 }, { currency: "USD", owed_minor: 2000, invoices: 2 }]);

    setScope(org, { role: "member" });
    await api(st.POST, "/api/billing/statements", { json: { contact_ids: [contactId] }, expect: 403 });
    setScope(other);
    const foreign = await api<{ sent: unknown[]; skipped: Array<{ reason: string }> }>(st.POST, "/api/billing/statements", { json: { contact_ids: [contactId] }, expect: 200 });
    expect(foreign.body).toMatchObject({ sent: [], skipped: [{ reason: "not_found" }] });
    setScope(org);
    const sent = await api<{ sent: unknown[] }>(st.POST, "/api/billing/statements", { json: { contact_ids: [contactId] }, expect: 200 });
    expect(sent.body.sent).toHaveLength(1);
    const one = await import("@/app/api/crm/contacts/[id]/statement/route");
    await api(one.POST, `/api/crm/contacts/${contactId}/statement`, { method: "POST", params: { id: contactId }, expect: 409 });
    const mail = await mails("statement");
    expect(mail).toHaveLength(1);
    expect(mail[0].recipient).toBe(email);
    expect(mail[0].body).toContain("/p/c/");
  });
});

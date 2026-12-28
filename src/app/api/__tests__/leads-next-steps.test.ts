import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireScope: vi.fn(),
  query: vi.fn(),
  queryOne: vi.fn(),
  loadLead: vi.fn(),
  contactForLead: vi.fn(),
  draftQuoteForContact: vi.fn(),
  bookContact: vi.fn(),
  sendEmail: vi.fn(),
  enqueue: vi.fn(),
  audit: vi.fn(),
  optedOut: vi.fn(),
}));

vi.mock("@/lib/auth/scope", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/scope")>("@/lib/auth/scope");
  return { ...actual, requireScope: m.requireScope };
});
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/audit", () => ({ recordAudit: m.audit }));
vi.mock("@/lib/request-limits", () => ({ rateLimitAsync: async () => ({ allowed: true }) }));
// The daily limit itself is covered in direct-email.flow.test.ts.
vi.mock("@/lib/notifications/direct", () => ({ sendDirectEmail: (_dataId: string, _kind: string, mail: unknown) => m.sendEmail(mail) }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: m.enqueue }));
vi.mock("@/lib/notifications/optouts", () => ({ optedOutOf: m.optedOut }));
vi.mock("@/lib/crm/convert", async () => {
  const actual = await vi.importActual<typeof import("@/lib/crm/convert")>("@/lib/crm/convert");
  return { ...actual, loadLead: m.loadLead, contactForLead: m.contactForLead, draftQuoteForContact: m.draftQuoteForContact, bookContact: m.bookContact };
});

import { POST as convert } from "@/app/api/leads/convert/route";
import { POST as reply } from "@/app/api/leads/reply/route";
import { ScopeError } from "@/lib/auth/scope";
import { ConvertError } from "@/lib/crm/convert";

const scopeWith = (allowed: string[]) => ({ dataId: "org-data", userId: "u1", email: "o@x.io", can: (a: string) => allowed.includes(a) });
const post = (body: unknown) => new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const LEAD = { id: "l1", data: JSON.stringify({ name: "Ana Diaz", email: "ana@x.io", phone: "+44 7700 900123", message: "Kitchen please" }), status: "new" };

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.optedOut.mockResolvedValue(false);
  m.loadLead.mockResolvedValue(LEAD);
  m.contactForLead.mockResolvedValue({ contact: { id: "c1", full_name: "Ana Diaz", lifecycle: "customer" }, created: true });
});

describe("POST /api/leads/convert", () => {
  it("needs a signed-in user with edit access to leads", async () => {
    m.requireScope.mockRejectedValueOnce(new ScopeError("UNAUTHORIZED"));
    expect((await convert(post({ leadId: "l1", to: "customer" }))).status).toBe(401);
    m.requireScope.mockRejectedValueOnce(new ScopeError("FORBIDDEN", "no"));
    expect((await convert(post({ leadId: "l1", to: "customer" }))).status).toBe(403);
    expect(m.requireScope).toHaveBeenCalledWith({ area: "leads", edit: true });
  });

  it("turns an enquiry into a customer and says where to look", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads", "crm"]));
    const res = await convert(post({ leadId: "l1", to: "customer" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, created: true, href: "/crm/c1", contact: { id: "c1" } });
    expect(m.loadLead).toHaveBeenCalledWith("org-data", "l1");
    expect(m.contactForLead.mock.calls[0][3]).toBe("customer");
    expect(m.audit).toHaveBeenCalledTimes(1);
  });

  it("an enquiry from another workspace is not found", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads", "crm"]));
    m.loadLead.mockResolvedValueOnce(null);
    expect((await convert(post({ leadId: "someone-elses", to: "customer" }))).status).toBe(404);
    expect(m.contactForLead).not.toHaveBeenCalled();
  });

  it("making a quote also needs billing, booking also needs the calendar", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads", "crm"]));
    expect((await convert(post({ leadId: "l1", to: "quote" }))).status).toBe(403);
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads", "crm", "billing"]));
    expect((await convert(post({ leadId: "l1", to: "booking", booking: { startsAt: "2027-01-05T10:00:00.000Z" } }))).status).toBe(403);
    expect(m.contactForLead).not.toHaveBeenCalled();
    // Without customer access nothing is created either.
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads"]));
    expect((await convert(post({ leadId: "l1", to: "customer" }))).status).toBe(403);
  });

  it("starts a draft quote for the customer", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads", "crm", "billing"]));
    m.draftQuoteForContact.mockResolvedValueOnce({ quote: { id: "q1", number: "QT-000007" }, contact: { id: "c1" } });
    const res = await convert(post({ leadId: "l1", to: "quote" }));
    expect(await res.json()).toMatchObject({ quote: { number: "QT-000007" }, href: "/billing" });
    expect(m.contactForLead.mock.calls[0][3]).toBe("prospect");
    expect(m.draftQuoteForContact).toHaveBeenCalledWith("org-data", "c1", "Kitchen please");
  });

  it("books them in, and reports a clash as a conflict", async () => {
    m.requireScope.mockResolvedValue(scopeWith(["leads", "crm", "calendar"]));
    m.bookContact.mockResolvedValueOnce({ booking: { id: "b1", starts_at: "2027-01-05T10:00:00.000Z" }, contact: {} });
    const ok = await convert(post({ leadId: "l1", to: "booking", booking: { startsAt: "2027-01-05T10:00:00.000Z" } }));
    expect(await ok.json()).toMatchObject({ booking: { id: "b1" }, href: "/calendar" });
    m.bookContact.mockRejectedValueOnce(new ConvertError(409, "That time clashes with another booking."));
    const clash = await convert(post({ leadId: "l1", to: "booking", booking: { startsAt: "2027-01-05T10:00:00.000Z" } }));
    expect(clash.status).toBe(409);
    expect((await clash.json()).detail).toMatch(/clashes/);
  });

  it("rejects bad bodies", async () => {
    m.requireScope.mockResolvedValue(scopeWith(["leads", "crm", "calendar"]));
    expect((await convert(post({ leadId: "l1", to: "wedding" }))).status).toBe(400);
    expect((await convert(post({ leadId: "l1", to: "booking" }))).status).toBe(400);
    expect((await convert(post({ leadId: "l1", to: "customer", extra: 1 }))).status).toBe(400);
  });
});

describe("POST /api/leads/reply", () => {
  it("needs edit access to leads", async () => {
    m.requireScope.mockRejectedValueOnce(new ScopeError("FORBIDDEN", "no"));
    expect((await reply(post({ leadId: "l1", channel: "email", body: "Hi" }))).status).toBe(403);
    expect(m.requireScope).toHaveBeenCalledWith({ area: "leads", edit: true });
  });

  it("sends the email to the address on the enquiry, never one from the request", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads"]));
    m.queryOne.mockResolvedValueOnce(LEAD);
    m.sendEmail.mockResolvedValueOnce({ success: true });
    m.query.mockResolvedValueOnce([]);
    const res = await reply(post({ leadId: "l1", channel: "email", subject: "Your kitchen", body: "Hi <b>Ana</b>\nWe can help." }));
    expect(res.status).toBe(200);
    const sent = m.sendEmail.mock.calls[0][0];
    expect(sent.to).toBe("ana@x.io");
    expect(sent.html).toContain("&lt;b&gt;Ana&lt;/b&gt;<br>We can help.");
    expect(m.queryOne.mock.calls[0][1]).toEqual(["l1", "org-data"]);
    expect(m.query.mock.calls[0][0]).toMatch(/UPDATE site_leads SET status/);
  });

  it("queues a text to the number on the enquiry", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads"]));
    m.queryOne.mockResolvedValueOnce(LEAD); // the enquiry
    m.query.mockResolvedValueOnce([]);
    const res = await reply(post({ leadId: "l1", channel: "sms", body: "Hi Ana, can we call you at 3?" }));
    expect(res.status).toBe(200);
    expect(m.enqueue).toHaveBeenCalledWith("org-data", expect.objectContaining({ channel: "sms", recipient: "+447700900123", body: "Hi Ana, can we call you at 3?" }));
  });

  it("never texts someone who opted out", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads"]));
    m.queryOne.mockResolvedValueOnce(LEAD);
    m.optedOut.mockResolvedValueOnce(true);
    const res = await reply(post({ leadId: "l1", channel: "sms", body: "Hello" }));
    expect(res.status).toBe(409);
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(m.optedOut).toHaveBeenCalledWith("org-data", "sms", { phone: "+44 7700 900123" });
  });

  it("never emails someone who opted out of email or was erased", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads"]));
    m.queryOne.mockResolvedValueOnce(LEAD);
    m.optedOut.mockResolvedValueOnce(true);
    const res = await reply(post({ leadId: "l1", channel: "email", subject: "Hi", body: "Hello" }));
    expect(res.status).toBe(409);
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.query).not.toHaveBeenCalled(); // the enquiry is not marked answered
    expect(m.optedOut).toHaveBeenCalledWith("org-data", "email", { email: "ana@x.io" });
  });

  it("says so when the enquiry has no email or phone, and when it is not theirs", async () => {
    m.requireScope.mockResolvedValue(scopeWith(["leads"]));
    m.queryOne.mockResolvedValueOnce({ id: "l2", data: JSON.stringify({ name: "No details" }) });
    expect((await reply(post({ leadId: "l2", channel: "email", body: "Hi" }))).status).toBe(400);
    m.queryOne.mockResolvedValueOnce({ id: "l2", data: JSON.stringify({ name: "No details" }) });
    expect((await reply(post({ leadId: "l2", channel: "sms", body: "Hi" }))).status).toBe(400);
    m.queryOne.mockResolvedValueOnce(null);
    expect((await reply(post({ leadId: "other", channel: "email", body: "Hi" }))).status).toBe(404);
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("a failed send is reported and the enquiry stays unanswered", async () => {
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads"]));
    m.queryOne.mockResolvedValueOnce(LEAD);
    m.sendEmail.mockResolvedValueOnce({ success: false, message: "Mail server down" });
    const res = await reply(post({ leadId: "l1", channel: "email", subject: "x", body: "Hi" }));
    expect(res.status).toBe(502);
    expect(m.query).not.toHaveBeenCalled();
  });
});

describe("the daily email limit", () => {
  const limited = { success: false, limited: true, message: "This workspace has reached its limit of 300 emails a day. Try again later." };

  it("is explained, and the enquiry stays unanswered", async () => {
    const { POST: send } = await import("@/app/api/leads/send/route");
    m.requireScope.mockResolvedValue(scopeWith(["leads"]));
    m.queryOne.mockResolvedValue(LEAD);
    m.sendEmail.mockResolvedValue(limited);
    const replied = await reply(post({ leadId: "l1", channel: "email", body: "Hi" }));
    expect(replied.status).toBe(429);
    expect(await replied.json()).toEqual({ error: "daily_limit", detail: limited.message });
    const sent = await send(post({ leadId: "l1", subject: "Hi", body: "Hello" }) as never);
    expect(sent.status).toBe(429);
    expect((await sent.json()).error).toBe(limited.message);
    expect(m.query).not.toHaveBeenCalled();
  });
});

describe("POST /api/leads/send", () => {
  it("does not email someone who asked for no email", async () => {
    const { POST: send } = await import("@/app/api/leads/send/route");
    m.requireScope.mockResolvedValueOnce(scopeWith(["leads"]));
    m.queryOne.mockResolvedValueOnce({ data: LEAD.data, draft_email_subject: "Hello", draft_email_body: "Hi" });
    m.optedOut.mockResolvedValueOnce(true);
    const res = await send(post({ leadId: "l1" }) as never);
    expect(res.status).toBe(409);
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
});

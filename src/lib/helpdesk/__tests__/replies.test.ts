import { beforeEach, describe, expect, it, vi } from "vitest";

const queryOne = vi.fn<(sql: string, params: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: (s: string, p: unknown[]) => queryOne(s, p), withRetry: (f: () => unknown) => f(), transaction: vi.fn() }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
const enqueue = vi.fn<(dataId: string, input: { subject: string; body: string; recipient: string; data: Record<string, unknown> }) => Promise<string>>();
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: (d: string, i: never) => enqueue(d, i), deliverInAppNow: async () => undefined }));
const issue = vi.fn<(...a: unknown[]) => Promise<{ token: string }>>();
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: (...a: unknown[]) => issue(...a), appOrigin: () => "https://app.test" }));
const locale = vi.fn(() => "en");
vi.mock("@/lib/i18n/public-server", () => ({ getRecipientI18n: async () => ({ locale: locale() }) }));
const member = vi.fn<(d: string, id: string) => Promise<boolean>>();
vi.mock("@/lib/auth/members", () => ({ isWorkspaceMember: (d: string, id: string) => member(d, id) }));

import { SavedReplySchema, PortalReplySchema } from "@/lib/helpdesk/http";
import { notifyCustomerReply, notifyNewTicket } from "@/lib/helpdesk/notices";
import { emailTicketReply } from "@/lib/helpdesk/reply-email";
import { fillSavedReply, insertAt } from "@/lib/helpdesk/reply-text";
import type { TicketMessageRow, TicketRow } from "@/lib/helpdesk/tickets";

const ticket = (over: Partial<TicketRow> = {}) =>
  ({ id: "t1", number: 7, subject: "Broken lamp", status: "pending", source: "portal", contact_id: "c1", requester_email: "Ada@Example.com", assigned_to: null, ...over }) as TicketRow;
const message = (over: Partial<TicketMessageRow> = {}) => ({ id: "m1", body: "Which bulb is it?", is_internal: false, ...over }) as TicketMessageRow;

beforeEach(() => {
  queryOne.mockReset().mockResolvedValue({ email: "ada@example.com " });
  enqueue.mockReset().mockResolvedValue("n1");
  issue.mockReset().mockResolvedValue({ token: "tok" });
  locale.mockReturnValue("en");
  member.mockReset().mockResolvedValue(true);
});

describe("the email that carries a reply", () => {
  const sent = () => enqueue.mock.calls[0][1];

  it("gives the customer a private link to answer on", async () => {
    expect(await emailTicketReply("org", ticket(), message(), { org: "Lamps Ltd" })).toBe(true);
    expect(issue).toHaveBeenCalledWith("org", "portal", "c1", 14);
    expect(sent().subject).toBe("Re: Broken lamp [#0007]");
    expect(sent().body).toContain("Which bulb is it?\n\nTo reply, open this request in your customer portal:\nhttps://app.test/p/c/tok?ticket=t1");
    expect(sent().body.endsWith("—\nLamps Ltd")).toBe(true);
  });

  it("writes the words around the link in the customer's language", async () => {
    locale.mockReturnValue("de");
    await emailTicketReply("org", ticket(), message(), { org: "Lamps Ltd" });
    expect(sent().body).toContain("Kundenportal:\nhttps://app.test/p/c/tok?ticket=t1");
  });

  it("never puts the link in an email to another address, or for a deleted customer", async () => {
    const plain = "Which bulb is it?\n\n—\nLamps Ltd";
    await emailTicketReply("org", ticket({ requester_email: "someone@else.example" }), message(), { org: "Lamps Ltd" });
    queryOne.mockResolvedValue(null);
    await emailTicketReply("org", ticket(), message(), { org: "Lamps Ltd" });
    await emailTicketReply("org", ticket({ contact_id: null }), message(), { org: "Lamps Ltd" });
    await emailTicketReply("org", ticket({ status: "closed" }), message(), { org: "Lamps Ltd" });
    expect(enqueue.mock.calls.map((c) => c[1].body)).toEqual([plain, plain, plain, plain]);
    expect(issue).not.toHaveBeenCalled();
    expect(queryOne.mock.calls[0][0]).toContain("deleted_at IS NULL");
  });

  it("still sends the reply when the link cannot be made, and never sends a note", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    issue.mockRejectedValue(new Error("down"));
    expect(await emailTicketReply("org", ticket(), message(), { org: "Lamps Ltd" })).toBe(true);
    expect(await emailTicketReply("org", ticket(), message({ is_internal: true }), { org: "Lamps Ltd" })).toBe(false);
    expect(enqueue).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });
});

describe("staff notices", () => {
  it("sends the customer's words only to the ticket's owner", async () => {
    await notifyCustomerReply("org", ticket({ assigned_to: "ann" }), "It is the E27 one");
    expect(enqueue.mock.calls[0][1]).toMatchObject({ body: "It is the E27 one", data: { member_user_id: "ann", category: "helpdesk", href: "/helpdesk?ticket=t1" } });
  });

  it("tells everybody, without details, when nobody owns the ticket or the owner has left", async () => {
    await notifyCustomerReply("org", ticket(), "secret words");
    member.mockResolvedValue(false);
    await notifyCustomerReply("org", ticket({ assigned_to: "gone" }), "secret words");
    await notifyNewTicket("org", ticket());
    expect(enqueue).toHaveBeenCalledTimes(3);
    for (const [, n] of enqueue.mock.calls) {
      expect(n.data).not.toHaveProperty("member_user_id");
      expect(`${n.subject} ${n.body}`).not.toMatch(/secret|Broken lamp|Ada/);
      expect(n.subject).toContain("#0007");
    }
  });
});

describe("saved reply text", () => {
  it("fills the blanks, once, as plain text", () => {
    const text = "Hi {{customer_name}}, about {{ ticket_number }}. {{Business_Name}} {{other}}";
    expect(fillSavedReply(text, { customer_name: "{{business_name}} $& <b>", ticket_number: "#0007", business_name: "Lamps Ltd" })).toBe("Hi {{business_name}} $& <b>, about #0007. Lamps Ltd {{other}}");
  });

  it("reads well when a detail is missing", () => {
    expect(fillSavedReply("Hi {{customer_name}}, thanks from {{business_name}}.", { customer_name: "  ", business_name: null })).toBe("Hi there, thanks from our team.");
  });

  it("goes in at the cursor and keeps the draft", () => {
    expect(insertAt("Hello  Bye", "TEXT", 6)).toEqual({ value: "Hello TEXT Bye", cursor: 10 });
    expect(insertAt("Hello", "!", undefined).value).toBe("Hello!");
    expect(insertAt("Hi", "!", 99).value).toBe("Hi!");
  });

  it("limits lengths", () => {
    expect(SavedReplySchema.safeParse({ title: "a".repeat(120), body: "b".repeat(10_000) }).success).toBe(true);
    for (const bad of [{ title: "  ", body: "b" }, { title: "a", body: " " }, { title: "a".repeat(121), body: "b" }, { title: "a", body: "b".repeat(10_001) }]) {
      expect(SavedReplySchema.safeParse(bad).success).toBe(false);
    }
    expect(PortalReplySchema.safeParse({ body: "x".repeat(5000) }).success).toBe(true);
    for (const body of ["", "   ", "x".repeat(5001)]) expect(PortalReplySchema.safeParse({ body }).success).toBe(false);
  });
});

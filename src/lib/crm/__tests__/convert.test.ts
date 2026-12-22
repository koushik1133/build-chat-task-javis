import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  createContact: vi.fn(),
  getContact: vi.fn(),
  updateContact: vi.fn(),
  createQuote: vi.fn(),
  createBooking: vi.fn(),
}));
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/crm/contacts", () => ({ createContact: m.createContact, getContact: m.getContact, updateContact: m.updateContact }));
vi.mock("@/lib/money/quotes", () => ({ createQuote: m.createQuote }));
vi.mock("@/lib/calendar/booking", () => {
  class BookingConflictError extends Error {}
  class BookingValidationError extends Error {}
  return { createBooking: m.createBooking, BookingConflictError, BookingValidationError };
});

import { bookContact, contactForLead, ConvertError, draftQuoteForContact, nextLifecycle } from "../convert";
import { BookingConflictError } from "@/lib/calendar/booking";
import { parseLeadData } from "@/lib/leads/parse";

const contact = (over: Record<string, unknown> = {}) => ({ id: "c1", full_name: "Ana Diaz", email: "ana@x.io", phone: "+44 7700 900123", lifecycle: "lead", ...over });
const fields = parseLeadData({ name: "Ana Diaz", email: "ana@x.io", phone: "+44 7700 900123", message: "Kitchen quote please" });

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
});

describe("lifecycle moves forward only", () => {
  it("promotes leads to customers and prospects, never backwards or sideways", () => {
    expect(nextLifecycle(null, "customer")).toBe("customer");
    expect(nextLifecycle("lead", "customer")).toBe("customer");
    expect(nextLifecycle("prospect", "customer")).toBe("customer");
    expect(nextLifecycle("churned", "customer")).toBe("customer");
    expect(nextLifecycle("customer", "prospect")).toBe("customer");
    expect(nextLifecycle("lead", "prospect")).toBe("prospect");
    expect(nextLifecycle("donor", "customer")).toBe("donor");
    expect(nextLifecycle("patient", "prospect")).toBe("patient");
  });
});

describe("contactForLead", () => {
  it("relinks an enquiry whose customer was deleted, so a second click does not make another one", async () => {
    let link: string | null = "gone";
    m.getContact.mockImplementation(async (_d: string, id: string) => (id === "new1" ? contact({ id: "new1", lifecycle: "customer" }) : null));
    m.createContact.mockResolvedValue(contact({ id: "new1", lifecycle: "customer" }));
    m.queryOne.mockImplementation(async (sql: string, params: unknown[]) => {
      if (!sql.startsWith("UPDATE site_leads")) return null;
      const takes = link === null || (sql.includes("contact_id = $4") && link === params[3]);
      if (takes) link = params[2] as string;
      return takes ? { id: "l1" } : null;
    });
    const phoneOnly = parseLeadData({ name: "Ana Diaz", phone: "+44 7700 900123" });

    await contactForLead("org", { id: "l1", data: "{}", status: "converted", contact_id: link }, phoneOnly, "customer");
    expect(link).toBe("new1");
    await contactForLead("org", { id: "l1", data: "{}", status: "converted", contact_id: link }, phoneOnly, "customer");
    expect(m.createContact).toHaveBeenCalledTimes(1);
  });

  it("reuses the customer already linked to the enquiry and promotes them", async () => {
    m.getContact.mockResolvedValueOnce(contact());
    m.updateContact.mockResolvedValueOnce(contact({ lifecycle: "customer" }));
    const r = await contactForLead("org", { id: "l1", data: "{}", status: "new", contact_id: "c1" }, fields, "customer");
    expect(r.created).toBe(false);
    expect(r.contact.lifecycle).toBe("customer");
    expect(m.createContact).not.toHaveBeenCalled();
    expect(m.updateContact).toHaveBeenCalledWith("org", "c1", { lifecycle: "customer" });
  });

  it("links an existing customer with the same email instead of making a second one", async () => {
    m.queryOne.mockResolvedValueOnce({ id: "c9" }); // same-email lookup
    m.queryOne.mockResolvedValueOnce({ id: "l1" }); // link claim
    m.getContact.mockResolvedValueOnce(contact({ id: "c9", lifecycle: "customer" }));
    const r = await contactForLead("org", { id: "l1", data: "{}", status: "new" }, fields, "prospect");
    expect(r).toMatchObject({ created: false, contact: { id: "c9" } });
    expect(m.createContact).not.toHaveBeenCalled();
    const sameEmail = m.queryOne.mock.calls[0];
    expect(sameEmail[0]).toMatch(/user_id = \$1 AND lower\(email\) = \$2/);
    expect(sameEmail[1]).toEqual(["org", "ana@x.io"]);
  });

  it("makes a new customer from the enquiry and claims the link atomically", async () => {
    m.queryOne.mockResolvedValueOnce(null); // no same-email customer
    m.createContact.mockResolvedValueOnce(contact({ id: "new1", lifecycle: "customer" }));
    m.queryOne.mockResolvedValueOnce({ id: "l1" }); // claim won
    const r = await contactForLead("org", { id: "l1", data: "{}", status: "new" }, fields, "customer");
    expect(r).toMatchObject({ created: true, contact: { id: "new1" } });
    expect(m.createContact.mock.calls[0][1]).toMatchObject({ full_name: "Ana Diaz", email: "ana@x.io", phone: "+44 7700 900123", lifecycle: "customer" });
    const claim = m.queryOne.mock.calls[1];
    expect(claim[0]).toMatch(/UPDATE site_leads SET contact_id = \$3.*WHERE id = \$1 AND user_id = \$2 AND \(contact_id IS NULL OR contact_id = \$4\)/);
    expect(claim[1]).toEqual(["l1", "org", "new1", null]);
  });

  it("when another click linked first, keeps theirs and removes the duplicate it just made", async () => {
    m.queryOne.mockResolvedValueOnce(null); // no email match
    m.createContact.mockResolvedValueOnce(contact({ id: "dup" }));
    m.queryOne.mockResolvedValueOnce(null); // claim lost
    m.queryOne.mockResolvedValueOnce({ id: "l1", data: "{}", status: "converted", contact_id: "winner" }); // loadLead
    m.getContact.mockResolvedValueOnce(contact({ id: "winner", lifecycle: "customer" }));
    m.query.mockResolvedValueOnce([]);
    const r = await contactForLead("org", { id: "l1", data: "{}", status: "new" }, fields, "customer");
    expect(r).toMatchObject({ created: false, contact: { id: "winner" } });
    expect(m.query.mock.calls[0][0]).toMatch(/DELETE FROM crm_contacts WHERE id = \$1 AND user_id = \$2/);
    expect(m.query.mock.calls[0][1]).toEqual(["dup", "org"]);
  });

  it("an enquiry with nothing to go on cannot become a customer", async () => {
    await expect(contactForLead("org", { id: "l1", data: "{}", status: "new" }, parseLeadData({ message: "hi" }), "customer")).rejects.toBeInstanceOf(ConvertError);
  });
});

describe("next steps", () => {
  it("a draft quote carries the enquiry and is for a customer of this workspace", async () => {
    m.getContact.mockResolvedValueOnce(contact());
    m.createQuote.mockResolvedValueOnce({ id: "q1", number: "QT-000001" });
    const r = await draftQuoteForContact("org", "c1", "  Kitchen   quote please ");
    expect(r.quote.number).toBe("QT-000001");
    expect(m.createQuote).toHaveBeenCalledWith("org", expect.objectContaining({ contact_id: "c1", items: [{ description: "Enquiry: Kitchen quote please", qty: 1, unit_minor: 0, tax_rate_bp: 0 }] }));
    m.getContact.mockResolvedValueOnce(null);
    await expect(draftQuoteForContact("org", "someone-elses", null)).rejects.toMatchObject({ status: 404 });
  });

  it("books the customer by hand and turns a clash into a conflict", async () => {
    m.getContact.mockResolvedValue(contact());
    m.createBooking.mockResolvedValueOnce({ booking: { id: "b1", starts_at: "2027-01-05T10:00:00.000Z" } });
    const ok = await bookContact("org", "c1", { startsAt: "2027-01-05T10:00:00.000Z", bookingTypeId: null });
    expect(ok.booking.id).toBe("b1");
    expect(m.createBooking.mock.calls[0][1]).toMatchObject({ contactId: "c1", source: "manual", name: "Ana Diaz", email: "ana@x.io" });
    m.createBooking.mockRejectedValueOnce(new BookingConflictError("That time clashes"));
    await expect(bookContact("org", "c1", { startsAt: "2027-01-05T10:00:00.000Z" })).rejects.toMatchObject({ status: 409 });
    await expect(bookContact("org", "c1", { startsAt: "garbage" })).rejects.toMatchObject({ status: 400 });
  });
});

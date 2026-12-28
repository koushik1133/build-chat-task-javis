import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  query: vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>(),
  queryOne: vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>(),
  getQuote: vi.fn(),
  getQuoteById: vi.fn(),
  reserveForQuote: vi.fn(async () => undefined),
  createInvoiceFromQuote: vi.fn(async () => ({ id: "inv9" })),
  fingerprintAcceptance: vi.fn(async () => null),
  requestQuoteDeposit: vi.fn(async () => "https://pay.test/dep"),
  onQuoteAccepted: vi.fn(async () => undefined),
  enqueueNotification: vi.fn(async () => "ob"),
}));
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: m.enqueueNotification }));
vi.mock("@/lib/money/quotes", () => ({
  businessName: vi.fn(async () => "Biz"),
  declineQuote: vi.fn(),
  getQuote: m.getQuote,
  getQuoteById: m.getQuoteById,
  quoteIsExpired: (q: { valid_until: string | null; status: string }) => Boolean(q.valid_until && new Date(q.valid_until).getTime() < Date.now() && q.status !== "accepted"),
}));
vi.mock("@/lib/money/invoices", () => ({ createInvoiceFromQuote: m.createInvoiceFromQuote }));
vi.mock("@/lib/inventory/stock", () => ({ reserveForQuote: m.reserveForQuote }));
vi.mock("@/lib/pdf/documents", () => ({ fingerprintAcceptance: m.fingerprintAcceptance }));
vi.mock("@/lib/money/email-locale", () => ({ recipientI18n: vi.fn(async () => ({ locale: "en" })) }));
vi.mock("@/lib/payment-plans/hooks", () => ({ requestQuoteDeposit: m.requestQuoteDeposit }));
vi.mock("@/lib/sales/deals", () => ({ onQuoteAccepted: m.onQuoteAccepted }));

import { acceptQuoteByStaff } from "@/lib/money/acceptance";

const quote = (over: Record<string, unknown> = {}) => ({
  id: "q1", contact_id: "c1", contact_name: "Ada Lovelace", contact_email: "ada@example.com", number: "Q-1", status: "sent", currency: "USD", total_minor: 5000,
  valid_until: null, terms_version: "v1", terms_text: "Terms text", current_version: 3, items: [{ description: "Chair", qty: 2, unit_minor: 2500, tax_rate_bp: 0, product_id: "p1" }], ...over,
});

beforeEach(() => {
  for (const f of Object.values(m)) (f as ReturnType<typeof vi.fn>).mockClear();
  m.getQuote.mockResolvedValue(quote());
  m.getQuoteById.mockResolvedValue(quote({ status: "accepted" }));
  m.query.mockReset().mockImplementation(async (sql: string) => (/UPDATE quotes SET status = 'accepted'/.test(sql) ? [{ id: "q1" }] : []));
  m.queryOne.mockReset().mockResolvedValue({ user_id: "org1" });
});

describe("marking a quote accepted by staff", () => {
  it("follows the online path: signed copy, stock reserved, invoice drafted, deposit asked, deal won, owner told", async () => {
    const out = await acceptQuoteByStaff("org1", "q1", { recordedBy: "sam@biz.test", note: "by phone on Monday" });
    expect(out).toMatchObject({ invoiceId: "inv9", depositUrl: "https://pay.test/dep", quote: { status: "accepted" } });
    expect(m.fingerprintAcceptance).toHaveBeenCalledTimes(1);
    expect(m.fingerprintAcceptance.mock.calls[0]).toMatchObject(["org1", expect.objectContaining({ id: "q1" }), expect.any(String), "Ada Lovelace (agreed by phone, recorded by sam@biz.test)"]);
    expect(m.reserveForQuote).toHaveBeenCalledWith("org1", "q1", expect.arrayContaining([expect.objectContaining({ product_id: "p1" })]));
    expect(m.createInvoiceFromQuote).toHaveBeenCalledWith("org1", "q1");
    expect(m.requestQuoteDeposit).toHaveBeenCalledWith("org1", expect.anything(), "inv9", "ada@example.com");
    expect(m.onQuoteAccepted).toHaveBeenCalledWith("org1", "q1");
    expect((m.enqueueNotification.mock.calls[0] as unknown as [string, { body: string }])[1].body).toMatch(/marked accepted for Ada Lovelace/);
  });

  it("records who recorded it on the acceptance, and that nothing was verified online", async () => {
    await acceptQuoteByStaff("org1", "q1", { recordedBy: "sam@biz.test", note: "by phone on Monday" });
    const ins = m.query.mock.calls.find(([sql]) => /INSERT INTO quote_acceptances/.test(sql));
    expect(ins?.[1]).toEqual(expect.arrayContaining(["q1", 3, "Ada Lovelace", "ada@example.com", "v1", "recorded by staff"]));
    const text = String((ins?.[1] as unknown[])[6]);
    expect(text).toMatch(/Recorded by sam@biz\.test on the customer's behalf/);
    expect(text).toMatch(/not verified online/);
    expect(text).toMatch(/by phone on Monday/);
    expect(text).toMatch(/Terms text/);
  });

  it("moves the quote with one conditional UPDATE inside the workspace, so two people cannot both accept it", async () => {
    await acceptQuoteByStaff("org1", "q1", { recordedBy: "sam" });
    const claim = m.query.mock.calls.find(([sql]) => /UPDATE quotes SET status = 'accepted'/.test(sql));
    expect(claim?.[0]).toMatch(/status IN \('draft', 'sent', 'viewed'\) RETURNING id/);
    expect(claim?.[1]).toEqual(["q1", "org1"]);
    m.query.mockImplementation(async () => []);
    await expect(acceptQuoteByStaff("org1", "q1", { recordedBy: "sam" })).rejects.toThrow(/can no longer be accepted/);
  });

  it("does not ask for a deposit when there is no email to send it to", async () => {
    m.getQuote.mockResolvedValue(quote({ contact_email: null }));
    await acceptQuoteByStaff("org1", "q1", { recordedBy: "sam" });
    expect(m.requestQuoteDeposit).not.toHaveBeenCalled();
    expect(m.createInvoiceFromQuote).toHaveBeenCalled();
  });

  it("refuses a quote that is accepted, declined, expired, empty or not in this workspace", async () => {
    m.getQuote.mockResolvedValue(null);
    await expect(acceptQuoteByStaff("org1", "nope", { recordedBy: "s" })).rejects.toThrow(/not found/i);
    expect(m.getQuote).toHaveBeenCalledWith("org1", "nope");
    for (const [over, re] of [
      [{ status: "accepted" }, /already been accepted/],
      [{ status: "declined" }, /declined/],
      [{ status: "expired" }, /expired/],
      [{ valid_until: "2020-01-01T00:00:00Z" }, /expired/],
      [{ items: [] }, /at least one line/],
    ] as Array<[Record<string, unknown>, RegExp]>) {
      m.getQuote.mockResolvedValue(quote(over));
      await expect(acceptQuoteByStaff("org1", "q1", { recordedBy: "s" })).rejects.toThrow(re);
    }
    expect(m.createInvoiceFromQuote).not.toHaveBeenCalled();
  });

  it("stays accepted when a later step fails", async () => {
    m.reserveForQuote.mockRejectedValueOnce(new Error("not enough stock"));
    m.createInvoiceFromQuote.mockRejectedValueOnce(new Error("boom"));
    const out = await acceptQuoteByStaff("org1", "q1", { recordedBy: "sam" });
    expect(out.invoiceId).toBeNull();
    expect(out.quote.status).toBe("accepted");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>(async () => null),
}));
vi.mock("@/lib/dsql", () => ({ ...db, isUndefinedColumn: (e: unknown) => e instanceof Error && /column/.test(e.message) }));
const outbox = vi.hoisted(() => ({ enqueueNotification: vi.fn(async () => "ob1") }));
vi.mock("@/lib/notifications/outbox", () => outbox);
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: vi.fn(async () => ({ url: "https://app.test/p/invoice/tok", path: "/p/invoice/tok", token: "tok" })) }));
const consent = vi.hoisted(() => ({ isTombstoned: vi.fn(async () => false) }));
vi.mock("@/lib/privacy/consent", () => consent);
vi.mock("@/lib/money/quotes", () => ({ businessName: vi.fn(async () => "Acme Salon") }));
vi.mock("@/lib/money/email-locale", () => ({
  recipientI18n: vi.fn(async () => ({ locale: "en" })),
  emailMoney: (_i: unknown, minor: number, cur: string) => `${cur} ${(minor / 100).toFixed(2)}`,
  emailDate: () => "Mon Jan 05 2026",
  emailGreeting: (_l: string, name: string | null) => (name ? `Hello ${name},` : "Hello,"),
}));

import { receiptNumber, sendPaymentReceipt } from "@/lib/money/receipts";

const payment = (over: Record<string, unknown> = {}) => ({
  id: "pay1", invoice_id: "inv1", provider: "cash", provider_ref: "manual:abc", amount_minor: "2500", currency: "USD", status: "succeeded",
  created_at: "2026-01-05T12:00:00Z", method: "cheque", reference: "CHQ 0042", receipt_sent_at: null,
  owner: "org1", inv_number: "INV-7", inv_contact_id: "c1", inv_total: "10000", inv_currency: "USD", ...over,
});

interface Setup { pay?: ReturnType<typeof payment> | null; contact?: Record<string, unknown> | null; hasOrder?: boolean; hasMembership?: boolean; hasInstalment?: boolean; hasCardCharge?: boolean; claim?: boolean; owed?: number }
function setup(o: Setup = {}) {
  const pay = o.pay === undefined ? payment() : o.pay;
  db.queryOne.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM invoice_payments p JOIN invoices i")) return pay;
    if (sql.includes("FROM orders WHERE invoice_id")) return o.hasOrder ? { x: 1 } : null;
    if (sql.includes("FROM subscription_charges")) return o.hasMembership ? { x: 1 } : null;
    if (sql.includes("FROM payment_plan_instalments")) return o.hasInstalment ? { x: 1 } : null;
    if (sql.includes("FROM payment_charges")) return o.hasCardCharge ? { x: 1 } : null;
    if (sql.includes("FROM crm_contacts")) return o.contact === undefined ? { full_name: "Ada", email: "ada@example.com", receipt_emails_opt_out: null } : o.contact;
    if (sql.includes("AS owed")) return { owed: o.owed ?? 7500 };
    return null;
  });
  db.query.mockImplementation(async (sql: string) => {
    if (sql.includes("receipt_sent_at = NOW() WHERE id = $1 AND receipt_sent_at IS NULL")) return o.claim === false ? [] : [{ id: "pay1" }];
    if (sql.includes("SELECT id FROM invoice_payments WHERE invoice_id")) return [{ id: "pay0" }, { id: "pay1" }];
    return [];
  });
}

beforeEach(() => {
  db.query.mockReset();
  db.queryOne.mockReset();
  outbox.enqueueNotification.mockClear();
  consent.isTombstoned.mockReset().mockResolvedValue(false);
});

describe("sendPaymentReceipt", () => {
  it("emails a numbered receipt with the method, the reference and the balance still owing", async () => {
    setup();
    const r = await sendPaymentReceipt("pay1");
    expect(r).toEqual({ sent: true, to: "ada@example.com", number: "INV-7-RPAY1" });
    expect(outbox.enqueueNotification).toHaveBeenCalledTimes(1);
    const [owner, mail] = outbox.enqueueNotification.mock.calls[0] as unknown as [string, { channel: string; recipient: string; subject: string; body: string; data: Record<string, unknown> }];
    expect(owner).toBe("org1");
    expect(mail.channel).toBe("email");
    expect(mail.recipient).toBe("ada@example.com");
    expect(mail.subject).toBe("Receipt INV-7-RPAY1 from Acme Salon");
    expect(mail.body).toContain("payment of USD 25.00 for invoice INV-7");
    expect(mail.body).toContain("Paid by: Cheque");
    expect(mail.body).toContain("Reference: CHQ 0042");
    expect(mail.body).toContain("Balance still owing: USD 75.00.");
    expect(mail.body).toContain("https://app.test/p/invoice/tok");
    expect(mail.data).toMatchObject({ kind: "payment_receipt", payment_id: "pay1", invoice_id: "inv1" });
  });

  it("says the invoice is paid in full when nothing is owed", async () => {
    setup({ owed: 0 });
    await sendPaymentReceipt("pay1");
    const mail = (outbox.enqueueNotification.mock.calls[0] as unknown as [string, { body: string }])[1];
    expect(mail.body).toContain("This invoice is now paid in full.");
    expect(mail.body).not.toContain("Balance still owing");
  });

  it.each([
    ["a shop, till or ticket order (it confirms itself)", { hasOrder: true }],
    ["a membership charge (it welcomes or renews itself)", { hasMembership: true }],
    ["a payment plan instalment (the plan says what is left)", { hasInstalment: true }],
    ["a charge to a saved card (instalment, payoff, fee: each tells the customer)", { hasCardCharge: true }],
  ])("sends nothing for %s", async (_name, o) => {
    setup(o);
    expect(await sendPaymentReceipt("pay1")).toEqual({ sent: false, reason: "own_receipt" });
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
  });

  it("sends nothing for a payment copied in from an accounting system", async () => {
    setup({ pay: payment({ provider: "accounting:xero" }) });
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "own_receipt" });
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
  });

  it("sends nothing when money only moved inside the workspace (gift card, held deposit)", async () => {
    for (const provider of ["gift_card", "deposit", "security_deposit"]) {
      setup({ pay: payment({ provider }) });
      expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "internal" });
    }
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
  });

  it("respects a customer who opted out of receipts, and one who has no email", async () => {
    setup({ contact: { full_name: "Ada", email: "ada@example.com", receipt_emails_opt_out: true } });
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "opted_out" });
    setup({ contact: { full_name: "Ada", email: "  ", receipt_emails_opt_out: null } });
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "no_email" });
    setup({ pay: payment({ inv_contact_id: null }) });
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "no_contact" });
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
  });

  it("never writes to a person who asked to be erased", async () => {
    setup();
    consent.isTombstoned.mockResolvedValue(true);
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "erased" });
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
  });

  it("sends one receipt per payment: a repeated event loses the claim", async () => {
    setup({ claim: false });
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "already_sent" });
    setup({ pay: payment({ receipt_sent_at: "2026-01-05T12:00:01Z" }) });
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "already_sent" });
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
  });

  it("gives the claim back when the email could not be queued, so the next try can send it", async () => {
    setup();
    outbox.enqueueNotification.mockRejectedValueOnce(new Error("outbox down"));
    await expect(sendPaymentReceipt("pay1")).rejects.toThrow(/outbox down/);
    expect(db.query.mock.calls.some(([sql]) => /receipt_sent_at = NULL WHERE id = \$1/.test(sql))).toBe(true);
  });

  it("a person's Resend sends again, can name another address, and still honours an opt-out", async () => {
    setup({ pay: payment({ receipt_sent_at: "2026-01-05T12:00:01Z" }), hasOrder: true });
    expect(await sendPaymentReceipt("pay1", { force: true })).toMatchObject({ sent: true, to: "ada@example.com" });
    expect(await sendPaymentReceipt("pay1", { force: true, to: "boss@example.com" })).toMatchObject({ sent: true, to: "boss@example.com" });
    setup({ contact: { full_name: "Ada", email: "ada@example.com", receipt_emails_opt_out: true } });
    expect(await sendPaymentReceipt("pay1", { force: true })).toMatchObject({ sent: false, reason: "opted_out" });
  });

  it("typing the address of the customer who opted out is not a way round it; another address still works", async () => {
    setup({ contact: { full_name: "Ada", email: "ada@example.com", receipt_emails_opt_out: true } });
    expect(await sendPaymentReceipt("pay1", { force: true, to: "  Ada@Example.com " })).toMatchObject({ sent: false, reason: "opted_out" });
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
    expect(await sendPaymentReceipt("pay1", { force: true, to: "books@example.com" })).toMatchObject({ sent: true, to: "books@example.com" });
  });

  it("keeps one number per payment: another payment dated earlier neither moves it nor takes it", () => {
    const first = receiptNumber("INV-7", "0f9c2b7e-1111-4a4a-9c9c-000000000001");
    const backdated = receiptNumber("INV-7", "a1b2c3d4-2222-4b4b-9d9d-000000000002");
    expect(first).toBe("INV-7-R0F9C2B7E");
    expect(backdated).not.toBe(first);
  });

  it("only a payment that went through has a receipt", async () => {
    setup({ pay: payment({ status: "pending" }) });
    expect(await sendPaymentReceipt("pay1")).toMatchObject({ sent: false, reason: "not_succeeded" });
    setup({ pay: null });
    expect(await sendPaymentReceipt("nope")).toMatchObject({ sent: false, reason: "payment_not_found" });
  });
});

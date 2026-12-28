import { beforeEach, describe, expect, it, vi } from "vitest";

/** A till gift card is emailed only once its sale stands: a failed sale deletes the card, so no code may have gone out. */
const eng = vi.hoisted(() => ({
  issueGiftCard: vi.fn(async (_d: string, i: { amountMinor: number; currency: string }) => ({ card: { id: "gc1", code_last4: "ABCD", initial_minor: i.amountMinor, currency: i.currency }, code: "AAAA-BBBB-CCCC-ABCD" })),
  findUsableCard: vi.fn(async () => ({ id: "gc1", order_id: "ord1", balance_minor: 5000, currency: "USD", message: null })),
}));
vi.mock("@/lib/engagement/giftcards", () => eng);
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []) }));
const outbox = vi.hoisted(() => ({ enqueueNotification: vi.fn(async () => "ob1") }));
vi.mock("@/lib/notifications/outbox", () => outbox);
vi.mock("@/lib/money/email-locale", () => ({ emailMoney: () => "$50.00", recipientI18n: vi.fn(async () => ({ locale: "en" })) }));
vi.mock("@/lib/i18n/email", () => ({ renderEmail: () => ({ subject: "s", body: "b" }), emailText: () => "" }));

import { issueTillGiftCards, mailTillGiftCards } from "@/lib/pos/giftcards";

describe("till gift card email timing", () => {
  beforeEach(() => {
    eng.issueGiftCard.mockClear();
    outbox.enqueueNotification.mockClear();
  });

  it("issuing a card never emails it: the sale is not finished yet", async () => {
    const cards = await issueTillGiftCards("org", { saleId: "s1", attempt: "a1", orderId: "ord1", currency: "USD", units: [{ line: 0, units: 2, face_minor: 5000 }], contact: null, email: "Buyer@X.test", undo: [] });
    expect(cards).toHaveLength(2);
    for (const c of eng.issueGiftCard.mock.calls) expect((c[1] as { sendEmail?: boolean }).sendEmail).toBe(false);
    expect(outbox.enqueueNotification).not.toHaveBeenCalled();
    expect(cards[0].emailed_to).toBe("buyer@x.test");
  });

  it("once the sale stands, each code with an address is emailed; one without is skipped", async () => {
    await mailTillGiftCards("org", "ord1", [
      { card_id: "gc1", code: "AAAA-BBBB-CCCC-ABCD", last4: "ABCD", amount_minor: 5000, currency: "USD", emailed_to: "buyer@x.test", line: 0 },
      { card_id: "gc2", code: "EEEE-FFFF-GGGG-WXYZ", last4: "WXYZ", amount_minor: 5000, currency: "USD", emailed_to: null, line: 0 },
    ]);
    expect(outbox.enqueueNotification).toHaveBeenCalledTimes(1);
    expect((outbox.enqueueNotification.mock.calls[0] as unknown[])[1]).toMatchObject({ recipient: "buyer@x.test" });
  });

  it("a failing email never throws into the sale", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    outbox.enqueueNotification.mockRejectedValueOnce(new Error("smtp down"));
    await expect(mailTillGiftCards("org", "ord1", [{ card_id: "gc1", code: "AAAA-BBBB-CCCC-ABCD", last4: "ABCD", amount_minor: 5000, currency: "USD", emailed_to: "b@x.test", line: 0 }])).resolves.toBeUndefined();
  });
});

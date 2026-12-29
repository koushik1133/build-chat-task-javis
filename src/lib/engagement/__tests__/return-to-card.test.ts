import { beforeEach, describe, expect, it, vi } from "vitest";

/** A refund to a gift card lands on that card while it works, and on one new card when it does not. Never on both. */
interface Card { id: string; status: string; expired: boolean; balance: number; contact?: unknown }
interface Row { id: string; card: string; amount: number; ref: string }
const db = vi.hoisted(() => ({ cards: [] as Card[], ledger: [] as Row[], beforeInsert: null as (() => void) | null }));

vi.mock("@/lib/dsql", () => {
  const live = (c: Card) => ["active", "redeemed"].includes(c.status) && !c.expired;
  const run = async (sql: string, v: unknown[] = []): Promise<unknown[]> => {
    if (/^SELECT l\.id/.test(sql)) return db.ledger.filter((l) => l.ref === `${v[1]}:${v[2]}`).map((l) => ({ id: l.id, gift_card_id: l.card, amount_minor: l.amount, code_last4: "WXYZ", currency: "USD" }));
    if (/^SELECT gift_card_id FROM gift_card_ledger/.test(sql)) return [{ gift_card_id: "old" }];
    if (/^SELECT id, balance_after/.test(sql)) return db.ledger.filter((l) => l.ref === `${v[2]}:${v[3]}`).map((l) => ({ id: l.id, balance_after: 0 }));
    if (/^SELECT balance_minor AS b/.test(sql)) return db.cards.filter((c) => c.id === v[0] && (!/status IN/.test(sql) || live(c))).map((c) => ({ b: c.balance }));
    if (/^SELECT id, code_last4/.test(sql)) return db.cards.filter((c) => c.id === v[0]).map((c) => ({ id: c.id, code_last4: "ABCD", initial_minor: 0, balance_minor: c.balance, currency: "USD", status: c.status, purchaser_contact_id: "buyer", recipient_email: "a@x.test", created_at: "2026-01-01" }));
    if (/^UPDATE gift_cards SET balance_minor/.test(sql)) {
      const c = db.cards.find((x) => x.id === v[0] && x.balance === v[3] && live(x));
      if (c) c.balance = v[2] as number;
      return c ? [{ id: c.id }] : [];
    }
    if (/^INSERT INTO gift_cards/.test(sql)) db.cards.push({ id: v[0] as string, status: "active", expired: false, balance: v[4] as number, contact: v[6] });
    if (/^INSERT INTO gift_card_ledger/.test(sql)) {
      db.beforeInsert?.();
      const own = v.length === 6; // written together with a new card
      const ref = own ? `${v[4]}:${v[5]}` : `${v[6]}:${v[7]}`;
      if (db.ledger.some((l) => l.ref === ref)) throw Object.assign(new Error("duplicate key"), { code: "23505" });
      db.ledger.push({ id: v[0] as string, card: v[2] as string, amount: (own ? v[3] : v[4]) as number, ref });
    }
    return [];
  };
  return {
    query: run,
    queryOne: async (sql: string, v?: unknown[]) => (await run(sql, v))[0] ?? null,
    withRetry: async <T,>(fn: () => Promise<T>) => fn(),
    transaction: async (fn: (c: unknown) => Promise<void>) => {
      const saved = structuredClone({ cards: db.cards, ledger: db.ledger });
      try {
        await fn({ query: async (sql: string, v: unknown[]) => ({ rows: await run(sql, v) }) });
      } catch (err) {
        db.cards = saved.cards;
        // What another request committed meanwhile stays.
        db.ledger = [...saved.ledger, ...db.ledger.filter((l) => l.id === "other")];
        throw err;
      }
    },
  };
});
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
const outbox = vi.hoisted(() => ({ enqueueNotification: vi.fn(async (_d: string, _n: { channel: string }) => "n1") }));
vi.mock("@/lib/notifications/outbox", () => outbox);

import { refundGiftCardPayment, returnToCard } from "../giftcards";

const ref = { refKind: "pos_refund", refId: "s1:p1:r1" };
beforeEach(() => {
  db.cards = [{ id: "old", status: "redeemed", expired: false, balance: 0 }];
  db.ledger = [];
  db.beforeInsert = null;
  outbox.enqueueNotification.mockClear();
});

describe("returnToCard", () => {
  it("puts the money back on a card that works, once", async () => {
    const first = await returnToCard("org", "old", 500, ref);
    expect(first.replacement).toBeNull();
    expect(await returnToCard("org", "old", 500, ref)).toEqual(first);
    expect(db.cards).toEqual([expect.objectContaining({ id: "old", balance: 500 })]);
  });

  it.each([["void", false], ["expired", false], ["redeemed", true]])("status %s, past its date %s: one new card, the old one untouched", async (status, expired) => {
    Object.assign(db.cards[0], { status, expired });
    const first = await returnToCard("org", "old", 500, ref, { orderId: "o1" });
    expect(first.replacement).toMatchObject({ amount_minor: 500, currency: "USD" });
    expect(first.replacement?.code?.slice(-4)).toBe(first.replacement?.last4);
    const again = await returnToCard("org", "old", 500, ref, { orderId: "o1" });
    expect(again.ledgerId).toBe(first.ledgerId);
    expect(again.replacement).toMatchObject({ card_id: first.replacement?.card_id, code: null });
    expect(db.cards.map((c) => c.balance)).toEqual([0, 500]);
  });

  it("belongs to the customer who paid with the old card, not to whoever once bought it as a present", async () => {
    db.cards[0].status = "void";
    await returnToCard("org", "old", 500, ref, { contactId: "customer" });
    await returnToCard("org", "old", 200, { ...ref, refId: "s2:p1:r1" });
    expect(db.cards.slice(1).map((c) => c.contact)).toEqual(["customer", "buyer"]);
  });

  it("tells the team and never writes to the customer by itself", async () => {
    db.cards[0].status = "void";
    await returnToCard("org", "old", 500, ref);
    expect(outbox.enqueueNotification.mock.calls.map((c) => c[1].channel)).toEqual(["in_app"]);
  });

  it("when another request gives the money back first, no second card is kept", async () => {
    db.cards[0].status = "void";
    db.beforeInsert = () => {
      db.beforeInsert = null;
      db.ledger.push({ id: "other", card: "new-by-other", amount: 500, ref: `${ref.refKind}:${ref.refId}` });
    };
    const r = await returnToCard("org", "old", 500, ref);
    expect(r).toMatchObject({ ledgerId: "other", replacement: { card_id: "new-by-other", code: null } });
    expect(db.cards.map((c) => c.id)).toEqual(["old"]);
  });

  it("refuses an unknown card and an amount that is not money", async () => {
    await expect(returnToCard("org", "nope", 500, ref)).rejects.toThrow("Gift card not found");
    await expect(returnToCard("org", "old", 0, ref)).rejects.toThrow();
    expect(db.cards).toHaveLength(1);
  });
});

describe("refundGiftCardPayment", () => {
  const claims: string[] = [];
  const claim = vi.fn(async (_c: unknown, ledgerId: string) => void claims.push(ledgerId));
  beforeEach(() => {
    claims.length = 0;
    claim.mockClear();
  });

  it("records the refund with the money, and refuses the same refund a second time", async () => {
    const id = await refundGiftCardPayment("org", "led0", 500, "inv1", 0, claim as never);
    expect(claims).toEqual([id]);
    await expect(refundGiftCardPayment("org", "led0", 500, "inv1", 0, claim as never)).rejects.toThrow("already refunded");
    expect(db.cards.map((c) => c.balance)).toEqual([500]);
    // The next refund of that payment starts from another amount.
    await refundGiftCardPayment("org", "led0", 200, "inv1", 500, claim as never);
    expect(db.cards.map((c) => c.balance)).toEqual([700]);
  });

  it("two at once: one credit on the card, one claim", async () => {
    const out = await Promise.allSettled([1, 2].map(() => refundGiftCardPayment("org", "led0", 500, "inv1", 0, claim as never)));
    expect(out.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(db.cards.map((c) => c.balance)).toEqual([500]);
    expect(claims).toHaveLength(1);
  });

  it("puts nothing on a card when the claim fails, whether it still works or not", async () => {
    claim.mockRejectedValue(new Error("Payment changed while refunding"));
    await expect(refundGiftCardPayment("org", "led0", 500, "inv1", 0, claim as never)).rejects.toThrow("Payment changed");
    db.cards[0].status = "void";
    await expect(refundGiftCardPayment("org", "led0", 500, "inv1", 0, claim as never)).rejects.toThrow("Payment changed");
    expect(db.cards.map((c) => c.balance)).toEqual([0]);
    expect(db.ledger).toEqual([]);
    claim.mockImplementation(async (_c, ledgerId) => void claims.push(ledgerId));
  });
});

/**
 * Till refunds that go wrong: the same refund sent twice (one after the other and at once), money that cannot be put
 * back on a gift card, and trying that again, for refunds and voids. Also what the sweep finishes when a request died,
 * and refunds to a gift card that no longer works.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ReplacementCard } from "@/lib/engagement/giftcards";
import type { RefundResult, SaleDTO } from "@/lib/pos/sales";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, waitForRows, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("till refunds that go wrong", () => {
  let org: TestOrg;
  let product: string;
  let registerId: string;
  let card: { id: string; code: string };

  const stock = async () => Number((await sqlOne<{ n: string }>(`SELECT stock_on_hand AS n FROM products WHERE user_id = $1 AND id = $2`, [org.dataId, product]))?.n);
  const balance = async () => Number((await sqlOne<{ b: string }>(`SELECT balance_minor AS b FROM gift_cards WHERE id = $1`, [card.id]))?.b);
  const refundRows = async (saleId: string) => (await sql(`SELECT id FROM pos_refunds WHERE sale_id = $1`, [saleId])).length;
  /** While its owner is wrong the card cannot be found, so nothing can be put on it. */
  const breakCard = () => sql(`UPDATE gift_cards SET user_id = 'elsewhere' WHERE id = $1`, [card.id]);
  const mendCard = () => sql(`UPDATE gift_cards SET user_id = $2 WHERE id = $1`, [card.id, org.dataId]);

  /** Three at 10.00: 20.00 on the gift card, the rest in cash. */
  async function sell(): Promise<SaleDTO> {
    const s = await import("@/app/api/pos/sales/route");
    const res = await api<{ sale: SaleDTO }>(s.POST, "/api/pos/sales", {
      json: { client_uuid: randomUUID(), register_id: registerId, lines: [{ product_id: product, qty: 3 }], tenders: [{ method: "gift_card", amount_minor: 2000, code: card.code }, { method: "cash", amount_minor: 1000 }] },
      expect: 201,
    });
    return res.body.sale;
  }
  async function refund(saleId: string, json: Record<string, unknown>, expected: number | number[]) {
    const r = await import("@/app/api/pos/sales/[id]/refund/route");
    return api<RefundResult & { error?: string }>(r.POST, `/api/pos/sales/${saleId}/refund`, { json, params: { id: saleId }, expect: expected });
  }

  beforeAll(async () => {
    org = await createTestOrg("pos-refund");
    setScope(org);
    const { createProduct } = await import("@/lib/inventory/products");
    product = (await createProduct(org.dataId, { name: "Mug", sku: "MUG", kind: "product", unit: "each", unit_price_minor: 1000, cost_minor: 100, currency: "USD", tax_rate_bp: 0, track_stock: true, stock_on_hand: 100, reorder_point: 0, active: true })).id;
    const r = await import("@/app/api/pos/registers/route");
    registerId = (await api<{ register: { id: string } }>(r.POST, "/api/pos/registers", { json: { name: "Till" }, expect: 201 })).body.register.id;
    const s = await import("@/app/api/pos/sessions/route");
    await api(s.POST, "/api/pos/sessions", { json: { register_id: registerId, opening_float_minor: 10_000 }, expect: 201 });
  });
  beforeEach(async () => {
    (await import("@/lib/request-limits")).resetRateLimits();
    const { issueGiftCard } = await import("@/lib/engagement/giftcards");
    const c = await issueGiftCard(org.dataId, { amountMinor: 2000, currency: "USD", issuedVia: "manual" });
    card = { id: c.card.id, code: c.code as string };
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId, "elsewhere"]);
  });

  it("sent again, a partial refund answers with the first one; a new id is a new refund", async () => {
    const sale = await sell();
    const before = await stock();
    const body = { refund_id: randomUUID(), lines: [{ line: 0, qty: 1 }], restock: true };
    const first = await refund(sale.id, body, 201);
    expect(first.body).toMatchObject({ duplicate: false, refund: { id: body.refund_id, amount_minor: 1000, items: [{ line: 0, qty: 1, amount_minor: 1000, restocked: 1 }] } });
    const again = await refund(sale.id, body, 200);
    expect(again.body).toMatchObject({ duplicate: true, refund: first.body.refund, sale: { refunded_minor: 1000 } });
    expect(await balance()).toBe(1000);
    expect(await stock()).toBe(before + 1);

    expect((await refund(sale.id, { ...body, lines: [{ line: 0, qty: 2 }] }, 409)).body.error).toBe("refund_id_used");
    const second = await refund(sale.id, { ...body, refund_id: randomUUID() }, 201);
    expect(second.body.sale.refunded_minor).toBe(2000);
  });

  it("sent several times at once, it is refunded once", async () => {
    const sale = await sell();
    const before = await stock();
    const body = { refund_id: randomUUID(), restock: true };
    const all = await Promise.all([1, 2, 3, 4].map(() => refund(sale.id, body, [200, 201])));
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of all) expect(r.body.refund).toMatchObject({ id: body.refund_id, amount_minor: 3000, cash_minor: 1000 });
    expect(await refundRows(sale.id)).toBe(1);
    expect(await balance()).toBe(2000);
    expect(await stock()).toBe(before + 3);
    const pays = await sql<{ r: string }>(`SELECT refunded_minor AS r FROM pos_payments WHERE sale_id = $1 ORDER BY created_at`, [sale.id]);
    expect(pays.map((p) => Number(p.r))).toEqual([2000, 1000]);
  });

  it("two different refunds at once never give back more than was paid", async () => {
    const sale = await sell();
    const all = await Promise.all([1, 2].map(() => refund(sale.id, { refund_id: randomUUID(), lines: [{ line: 0, qty: 2 }] }, [201, 400, 409])));
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await refundRows(sale.id)).toBe(1);
  });

  it("an id used on one sale cannot be used on another", async () => {
    const a = await sell();
    const body = { refund_id: randomUUID(), lines: [{ line: 0, qty: 1 }] };
    await refund(a.id, body, 201);
    const s = await import("@/app/api/pos/sales/route");
    const other = (await api<{ sale: SaleDTO }>(s.POST, "/api/pos/sales", { json: { client_uuid: randomUUID(), register_id: registerId, lines: [{ product_id: product, qty: 1 }], tenders: [{ method: "cash", amount_minor: 1000 }] }, expect: 201 })).body.sale;
    await refund(other.id, body, 409);
    expect(await refundRows(other.id)).toBe(0);
    expect((await sqlOne<{ s: string }>(`SELECT status AS s FROM pos_sales WHERE id = $1`, [other.id]))?.s).toBe("completed");
  });

  it("says when the gift card did not get its money, and sending the refund again gives back only that", async () => {
    const sale = await sell();
    const before = await stock();
    const body = { refund_id: randomUUID(), restock: true };
    await breakCard();
    const first = await refund(sale.id, body, 201);
    expect(first.body.refund.tenders.map((t) => [t.method, t.returned])).toEqual([["gift_card", false], ["cash", true]]);
    expect((await refund(sale.id, body, 200)).body.refund.tenders[0].returned).toBe(false);
    await mendCard();
    expect(await balance()).toBe(0);

    const retried = await Promise.all([1, 2].map(() => refund(sale.id, body, 200)));
    for (const r of retried) expect(r.body.refund.tenders.every((t) => t.returned)).toBe(true);
    await refund(sale.id, body, 200);
    expect(await balance()).toBe(2000);
    expect(await stock()).toBe(before + 3);
    expect(await refundRows(sale.id)).toBe(1);
  });

  it("a refund whose request died before its stock moved is finished when it is sent again, once", async () => {
    const sale = await sell();
    const body = { refund_id: randomUUID(), lines: [{ line: 0, qty: 1 }] };
    await refund(sale.id, body, 201);
    const before = await stock();
    // The row as it stands right after the refund is recorded with restock on.
    await sql(`UPDATE pos_refunds SET items = $2 WHERE id = $1`, [body.refund_id, JSON.stringify([{ line: 0, qty: 1, amount_minor: 1000, restocked: 0, stock: { units: 1, moves: [{ product_id: product, qty: 1, location_id: null }] } }])]);
    const all = await Promise.all([1, 2, 3].map(() => refund(sale.id, body, 200)));
    expect(all[0].body.refund.items[0]).not.toHaveProperty("stock");
    expect((await refund(sale.id, body, 200)).body.refund.items[0].restocked).toBe(1);
    expect(await stock()).toBe(before + 1);
  });

  it("takes the points back and writes the audit entry even when the request dies before the money moved", async () => {
    const sale = await sell();
    const contact = `c-${sale.id}`;
    await sql(`UPDATE pos_sales SET contact_id = $2, discounts = $3 WHERE id = $1`, [sale.id, contact, JSON.stringify({ ...sale.discounts, earned_points: 30, earn_base_minor: 3000 })]);
    await sql(`INSERT INTO loyalty_accounts (id, user_id, contact_id, balance, lifetime_points) VALUES ($1, $2, $3, 30, 30)`, [`a-${sale.id}`, org.dataId, contact]);
    const points = async () => Number((await sqlOne<{ b: string }>(`SELECT balance AS b FROM loyalty_accounts WHERE id = $1`, [`a-${sale.id}`]))?.b);
    const body = { refund_id: randomUUID() };
    // The database refuses to save what became of the money of this one refund.
    const name = `die_${body.refund_id.replace(/-/g, "")}`;
    await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'connection lost'; END $$`);
    try {
      await sql(`CREATE TRIGGER ${name} BEFORE UPDATE ON pos_refunds FOR EACH ROW WHEN (OLD.id = '${body.refund_id}') EXECUTE FUNCTION ${name}()`);
      expect((await refund(sale.id, body, [500, 503])).body).not.toHaveProperty("refund");
    } finally {
      await sql(`DROP FUNCTION ${name}() CASCADE`);
    }
    expect(await points()).toBe(0);
    await waitForRows(`SELECT id FROM audit_log WHERE action = 'pos.sale.refunded' AND entity_id = $1`, [sale.id]);

    expect((await refund(sale.id, body, 200)).body.refund.tenders.every((t) => t.returned)).toBe(true);
    expect(await balance()).toBe(2000);
    expect(await points()).toBe(0);
  });

  it("a void keeps the payment open until its money is back, and voiding again returns only that", async () => {
    const sale = await sell();
    const before = await stock();
    const v = await import("@/app/api/pos/sales/[id]/void/route");
    const voidIt = async () => (await api<{ sale: SaleDTO }>(v.POST, `/api/pos/sales/${sale.id}/void`, { json: {}, params: { id: sale.id }, expect: 200 })).body.sale;
    await breakCard();
    const first = await voidIt();
    expect(first.status).toBe("voided");
    expect(first.payments.map((p) => [p.method, p.status])).toEqual([["gift_card", "succeeded"], ["cash", "voided"]]);
    await mendCard();
    expect((await voidIt()).payments.every((p) => p.status === "voided")).toBe(true);
    await voidIt();
    expect(await balance()).toBe(2000);
    expect(await stock()).toBe(before + 3);
  });

  /** A customer with 30 points from this sale, and the sale as it stands right after a void claimed it. */
  async function cutOffVoid(sale: SaleDTO): Promise<() => Promise<number>> {
    const contact = `v-${sale.id}`;
    await sql(`INSERT INTO loyalty_accounts (id, user_id, contact_id, balance, lifetime_points) VALUES ($1, $2, $3, 50, 50)`, [`va-${sale.id}`, org.dataId, contact]);
    await sql(
      `UPDATE pos_sales SET contact_id = $2, discounts = $3, status = 'voided', voided_at = NOW(), void_work = $4, void_tried_at = NOW() - INTERVAL '10 minutes', void_tries = 0 WHERE id = $1`,
      [sale.id, contact, JSON.stringify({ ...sale.discounts, earned_points: 30 }), JSON.stringify({ actor: org.dataId, reason: "Wrong items" })]
    );
    return async () => Number((await sqlOne<{ b: string }>(`SELECT balance AS b FROM loyalty_accounts WHERE id = $1`, [`va-${sale.id}`]))?.b);
  }
  const voidAgain = async (saleId: string) => {
    const v = await import("@/app/api/pos/sales/[id]/void/route");
    return api<{ sale: SaleDTO; gift_cards?: ReplacementCard[] }>(v.POST, `/api/pos/sales/${saleId}/void`, { json: {}, params: { id: saleId }, expect: 200 });
  };
  const orderStatus = async (sale: SaleDTO) => (await sqlOne<{ s: string }>(`SELECT status AS s FROM orders WHERE id = $1`, [sale.order_id]))?.s;
  const voidLeft = async (saleId: string) => (await sqlOne<{ w: string | null }>(`SELECT void_work AS w FROM pos_sales WHERE id = $1`, [saleId]))?.w;

  it("a void cut off right after it was claimed is finished by the sweep, each part once", async () => {
    const { recoverStaleVoids } = await import("@/lib/pos/sales");
    const sale = await sell();
    const before = await stock();
    const points = await cutOffVoid(sale);
    await recoverStaleVoids();
    await recoverStaleVoids();
    await Promise.all([voidAgain(sale.id), voidAgain(sale.id)]);
    expect(await stock()).toBe(before + 3);
    expect(await balance()).toBe(2000);
    expect(await points()).toBe(20);
    expect(await orderStatus(sale)).toBe("cancelled");
    expect(await voidLeft(sale.id)).toBeNull();
    await waitForRows(`SELECT id FROM events WHERE type = 'order.cancelled' AND entity_id = $1`, [sale.order_id]);
    expect(await sql(`SELECT id FROM events WHERE type = 'order.cancelled' AND entity_id = $1`, [sale.order_id])).toHaveLength(1);
  });

  it("the sweep and two people voiding again at the same moment restore everything once", async () => {
    const { recoverStaleVoids } = await import("@/lib/pos/sales");
    const sale = await sell();
    const before = await stock();
    const points = await cutOffVoid(sale);
    await Promise.all([recoverStaleVoids(), voidAgain(sale.id), voidAgain(sale.id)]);
    expect(await stock()).toBe(before + 3);
    expect(await balance()).toBe(2000);
    expect(await points()).toBe(20);
  });

  it("points that were already spent do not keep a void open, and what is left is taken", async () => {
    const { recoverStaleVoids } = await import("@/lib/pos/sales");
    const sale = await sell();
    const points = await cutOffVoid(sale);
    await sql(`UPDATE loyalty_accounts SET balance = 12 WHERE id = $1`, [`va-${sale.id}`]);
    await recoverStaleVoids();
    expect(await points()).toBe(0);
    expect(await voidLeft(sale.id)).toBeNull();
  });

  it("a step that fails keeps the void open; the next try finishes only that", async () => {
    const { recoverStaleVoids } = await import("@/lib/pos/sales");
    const sale = await sell();
    const before = await stock();
    await cutOffVoid(sale);
    await breakCard();
    await recoverStaleVoids();
    expect(await voidLeft(sale.id)).not.toBeNull();
    expect(await stock()).toBe(before + 3);
    await mendCard();
    await recoverStaleVoids(); // too soon: the next try waits
    expect(await balance()).toBe(0);
    await sql(`UPDATE pos_sales SET void_tried_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [sale.id]);
    await recoverStaleVoids();
    expect(await balance()).toBe(2000);
    expect(await stock()).toBe(before + 3);
    expect(await voidLeft(sale.id)).toBeNull();
  });

  const age = (refundId: string) => sql(`UPDATE pos_refunds SET created_at = NOW() - INTERVAL '1 day', settle_tried_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [refundId]);

  it("a restock that failed stays on the refund and the sweep does it once", async () => {
    const { settleOpenRefunds } = await import("@/lib/pos/sales");
    const sale = await sell();
    const before = await stock();
    const body = { refund_id: randomUUID(), lines: [{ line: 0, qty: 2 }], restock: true };
    // The database refuses this refund's stock movement, and with it the stock change.
    const name = `nostock_${body.refund_id.replace(/-/g, "")}`;
    await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'connection lost'; END $$`);
    try {
      await sql(`CREATE TRIGGER ${name} BEFORE INSERT ON stock_movements FOR EACH ROW WHEN (NEW.ref_id = '${body.refund_id}') EXECUTE FUNCTION ${name}()`);
      expect((await refund(sale.id, body, 201)).body.refund.items[0].restocked).toBe(0);
    } finally {
      await sql(`DROP FUNCTION ${name}() CASCADE`);
    }
    expect(await stock()).toBe(before);
    await age(body.refund_id);
    await Promise.all([settleOpenRefunds(), refund(sale.id, body, 200)]);
    await age(body.refund_id);
    await settleOpenRefunds();
    expect(await stock()).toBe(before + 2);
    expect((await refund(sale.id, body, 200)).body.refund.items[0].restocked).toBe(2);
    expect(await stock()).toBe(before + 2);
  });

  it("an abandoned gift card refund is completed by the sweep, once; finished cash refunds are left alone", async () => {
    const { settleOpenRefunds } = await import("@/lib/pos/sales");
    const sale = await sell();
    const body = { refund_id: randomUUID() };
    await breakCard();
    await refund(sale.id, body, 201);
    await mendCard();
    await age(body.refund_id);
    await Promise.all([settleOpenRefunds(), refund(sale.id, body, 200)]);
    expect(await balance()).toBe(2000);
    const tries = async () => Number((await sqlOne<{ n: string | null }>(`SELECT settle_tries AS n FROM pos_refunds WHERE id = $1`, [body.refund_id]))?.n ?? 0);
    await age(body.refund_id);
    const had = await tries();
    await settleOpenRefunds();
    expect(await tries()).toBe(had);
    expect(await balance()).toBe(2000);
  });

  const newCardsOf = (sale: SaleDTO) => sql<{ id: string; balance_minor: string; status: string; issued_via: string }>(`SELECT id, balance_minor, status, issued_via FROM gift_cards WHERE user_id = $1 AND order_id = $2`, [org.dataId, sale.order_id]);

  it.each([
    ["voided", async () => void (await (await import("@/lib/engagement/giftcards")).voidGiftCard(org.dataId, card.id))],
    ["past its date", async () => void (await sql(`UPDATE gift_cards SET expires_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [card.id]))],
  ])("a refund to a card that is %s goes on one new card, whose code works", async (_what, kill) => {
    const { findUsableCard } = await import("@/lib/engagement/giftcards");
    const sale = await sell();
    await kill();
    const body = { refund_id: randomUUID() };
    const first = await refund(sale.id, body, 201);
    expect(first.body.refund.tenders.every((t) => t.returned)).toBe(true);
    expect(first.body.gift_cards).toEqual([expect.objectContaining({ amount_minor: 2000, currency: "USD", code: expect.stringMatching(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/) })]);
    const again = await refund(sale.id, body, 200);
    expect(again.body).not.toHaveProperty("gift_cards");
    expect(await balance()).toBe(0);
    const made = await newCardsOf(sale);
    expect(made.map((c) => [Number(c.balance_minor), c.status, c.issued_via])).toEqual([[2000, "active", "store_credit"]]);
    expect(await findUsableCard(org.dataId, first.body.gift_cards?.[0].code as string)).toMatchObject({ id: made[0].id, balance_minor: 2000 });
    // Nobody outside the team was written to; the team was.
    const notes = await waitForRows<{ channel: string }>(`SELECT channel FROM notification_outbox WHERE user_id = $1 AND data LIKE $2`, [org.dataId, `%${made[0].id}%`]);
    expect(notes.map((n) => n.channel)).toEqual(["in_app"]);
  });

  it("asked for at once, a refund to a dead card makes one new card, and a voided sale does the same", async () => {
    const { returnToCard, voidGiftCard } = await import("@/lib/engagement/giftcards");
    const sale = await sell();
    await voidGiftCard(org.dataId, card.id);
    const ref = { refKind: "pos_refund", refId: `${sale.id}:race` };
    const all = await Promise.all([1, 2, 3, 4].map(() => returnToCard(org.dataId, card.id, 500, ref, { orderId: sale.order_id })));
    expect(new Set(all.map((r) => r.ledgerId)).size).toBe(1);
    expect(all.filter((r) => r.replacement?.code)).toHaveLength(1);
    expect(await newCardsOf(sale)).toHaveLength(1);

    const done = await voidAgain(sale.id);
    expect(done.body.gift_cards).toHaveLength(1);
    expect(done.body.sale.payments.every((p) => p.status === "voided")).toBe(true);
    expect((await newCardsOf(sale)).reduce((s, c) => s + Number(c.balance_minor), 0)).toBe(2500);
  });

  it("staff can make a new code for a card whose code was lost; the old one stops working", async () => {
    const { findUsableCard } = await import("@/lib/engagement/giftcards");
    const r = await import("@/app/api/engagement/gift-cards/[id]/code/route");
    const res = await api<{ code: string; emailed: boolean }>(r.POST, `/api/engagement/gift-cards/${card.id}/code`, { json: {}, params: { id: card.id }, expect: 201 });
    expect(res.body.emailed).toBe(false);
    expect(await findUsableCard(org.dataId, card.code)).toBeNull();
    expect(await findUsableCard(org.dataId, res.body.code)).toMatchObject({ id: card.id, balance_minor: 2000 });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/** A refund that was cut off after the money went back is finished once: one credit note, one closed order, one event. */
interface Refund { id: string; user_id: string; refund_key: string; source_kind: string; source_id: string; invoice_id: string; provider: string; refund_ref: string | null; amount_minor: number; currency: string; reason: string | null; status: string; followup: string | null; tried: number; tries: number }
const db = vi.hoisted(() => ({ refunds: [] as unknown[], refunded: 0, notes: [] as Array<{ id: string; status: string; total: number }>, columns: true }));
const refunds = () => db.refunds as Refund[];

vi.mock("@/lib/dsql", () => {
  const run = async (sql: string, v: unknown[] = []): Promise<unknown[]> => {
    const all = db.refunds as Refund[];
    if (/information_schema\.columns/.test(sql)) return db.columns ? ["id", "followup", "followup_tried_at", "followup_tries"].map((c) => ({ table_name: "payment_refunds", column_name: c })) : [{ table_name: "payment_refunds", column_name: "id" }];
    const due = (r: Refund, now: string) => r.followup !== null && ["succeeded", "pending"].includes(r.status) && r.tries < 10 && r.tried < Date.parse(now) - 600_000 * 2 ** r.tries;
    if (/^SELECT id FROM payment_refunds WHERE followup_tried_at/.test(sql)) return all.filter((r) => due(r, v[0] as string)).map((r) => ({ id: r.id }));
    if (/^UPDATE payment_refunds SET followup_tried_at/.test(sql)) {
      const r = all.find((x) => x.id === v[0] && due(x, v[1] as string));
      if (!r) return [];
      r.tried = Date.parse(v[1] as string);
      r.tries++;
      return [{ ...r, followup_tries: r.tries }];
    }
    if (/^SELECT followup FROM payment_refunds/.test(sql)) return all.filter((r) => r.id === v[0]);
    if (/^UPDATE payment_refunds SET followup = \$2/.test(sql)) {
      for (const r of all) if (r.id === v[0]) r.followup = v[1] as string;
      return [];
    }
    if (/^DELETE FROM payment_refunds/.test(sql)) {
      const gone = all.filter((r) => r.id === v[0] && r.followup !== null && (v[1] as string[]).includes(r.provider));
      db.refunds = all.filter((r) => !gone.includes(r));
      return gone;
    }
    if (/^UPDATE payment_refunds SET followup = NULL/.test(sql)) {
      const r = all.find((x) => x.id === v[0] && x.followup !== null);
      if (r) r.followup = null;
      return r ? [{ id: r.id }] : [];
    }
    if (/^UPDATE invoice_payments SET refunded_minor = COALESCE\(refunded_minor, 0\) \+/.test(sql)) {
      if (db.refunded !== v[2]) return [];
      db.refunded += v[1] as number;
      return [{ id: v[0] }];
    }
    if (/FROM credit_notes n/.test(sql)) return db.notes.filter((n) => n.id === v[0]).map((n) => ({ id: n.id, number: "CN-1", items: "[]", total_minor: n.total, tax_breakdown: "[]", currency: "USD", status: n.status, invoice_id: "inv1" }));
    if (/INSERT INTO credit_notes/.test(sql)) db.notes.push({ id: v[0] as string, status: "draft", total: v[8] as number });
    if (/^UPDATE invoices SET updated_at = updated_at/.test(sql)) return [{ status: "paid", total_minor: "1000", currency: "USD" }];
    if (/^UPDATE credit_notes SET status = \$3/.test(sql)) {
      const n = db.notes.find((x) => x.id === v[0] && x.status === "draft");
      if (n) n.status = v[2] as string;
      return n ? [{ id: n.id }] : [];
    }
    return [];
  };
  return {
    query: run,
    queryOne: async (sql: string, v?: unknown[]) => (await run(sql, v))[0] ?? null,
    withRetry: async <T,>(fn: () => Promise<T>) => fn(),
    transaction: async (fn: (c: unknown) => Promise<void>) => fn({ query: async (sql: string, v: unknown[]) => ({ rows: await run(sql, v) }) }),
  };
});
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
vi.mock("@/lib/docs/numbering", () => ({ nextDocNumber: vi.fn(async () => "CN-1") }));
const bus = vi.hoisted(() => ({ emitEvent: vi.fn(async (_d: string, _e: { type: string }) => undefined) }));
vi.mock("@/lib/events/bus", () => bus);
vi.mock("@/lib/payments/refunds", () => ({ refundOnce: vi.fn() }));
vi.mock("@/lib/money/settings", () => ({ getBillingSettings: vi.fn(async () => ({ credit_note_prefix: "CN", prices_include_tax: false, tax_rounding: "per_line" })) }));
vi.mock("@/lib/payment-plans/plans", () => ({ reconcilePlan: vi.fn(async () => undefined) }));
vi.mock("@/lib/payments/holds", () => ({ checkOverpayment: vi.fn(async () => undefined), openHoldTotal: vi.fn(async () => 0) }));
const notify = vi.hoisted(() => ({ notifyTeam: vi.fn(async (..._a: unknown[]) => undefined) }));
vi.mock("@/lib/payments/notify", () => notify);
const invoices = vi.hoisted(() => ({ getInvoice: vi.fn(), listPayments: vi.fn(), recomputeInvoiceStatus: vi.fn(async () => "refunded") }));
vi.mock("@/lib/money/invoices", () => invoices);
const orders = vi.hoisted(() => ({ finishOrderRefund: vi.fn(async (..._a: unknown[]) => undefined) }));
vi.mock("@/lib/storefront/orders", () => orders);

import { finishSentRefunds } from "@/lib/money/credit-notes";
import { claimBeforeSend, type RefundFollowUp } from "@/lib/payments/refund-followup";

const work = (over: Partial<RefundFollowUp> = {}): RefundFollowUp => ({ claimed: true, credit: true, credit_minor: 1000, note_id: "note1", credit_note_id: null, ...over });
const sent = (w: RefundFollowUp, over: Partial<Refund> = {}): Refund => ({ id: "r1", user_id: "org", refund_key: "payment:p1:0", source_kind: "invoice", source_id: "p1", invoice_id: "inv1", provider: "stripe", refund_ref: "re_1", amount_minor: 1000, currency: "USD", reason: null, status: "succeeded", followup: JSON.stringify(w), tried: Date.now(), tries: 0, ...over });
const after = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const refundedEvents = () => bus.emitEvent.mock.calls.filter(([, e]) => e.type === "payment.refunded").length;

beforeEach(() => {
  db.refunds = [];
  db.notes = [];
  db.refunded = 1000;
  vi.clearAllMocks();
  invoices.getInvoice.mockImplementation(async () => ({
    id: "inv1", number: "INV-1", status: "paid", currency: "USD", total_minor: 1000, subtotal_minor: 1000, tax_minor: 0, contact_id: null, items: [{ description: "Work", qty: 1, unit_minor: 1000 }],
    credited_minor: db.notes.filter((n) => n.status !== "draft").reduce((s, n) => s + n.total, 0), refund_due_minor: 0,
  }));
  invoices.listPayments.mockImplementation(async () => [{ id: "p1", status: "succeeded", amount_minor: 1000, refunded_minor: db.refunded }]);
});

describe("finishSentRefunds", () => {
  it("writes the credit note, works out the status, closes the order and reports the refund, once", async () => {
    db.refunds = [sent(work({ order: { id: "o1" } }))];
    expect(await finishSentRefunds(50, after(5))).toEqual({ checked: 0, finished: 0 });
    expect(await finishSentRefunds(50, after(11))).toEqual({ checked: 1, finished: 1 });
    expect(await finishSentRefunds(50, after(60))).toEqual({ checked: 0, finished: 0 });
    expect(db.notes).toEqual([{ id: "note1", status: "applied", total: 1000 }]);
    expect(orders.finishOrderRefund).toHaveBeenCalledExactlyOnceWith("org", "inv1", { id: "o1" }, true);
    expect(refundedEvents()).toBe(1);
    expect(refunds()[0].followup).toBeNull();
  });

  it("finds the credit note of the first run instead of writing another, even when money is owed again", async () => {
    db.refunds = [sent(work())];
    invoices.recomputeInvoiceStatus.mockRejectedValueOnce(new Error("down")); // after the note's own status update
    invoices.recomputeInvoiceStatus.mockRejectedValueOnce(new Error("down"));
    expect(await finishSentRefunds(50, after(11))).toEqual({ checked: 1, finished: 0 });
    expect(refundedEvents()).toBe(0);
    invoices.listPayments.mockResolvedValue([]); // a later refund left money owing
    expect(await finishSentRefunds(50, after(60))).toEqual({ checked: 1, finished: 1 });
    expect(db.notes).toHaveLength(1);
    expect(refundedEvents()).toBe(1);
  });

  it("issues a note that was left as a draft", async () => {
    db.refunds = [sent(work())];
    db.notes = [{ id: "note1", status: "draft", total: 1000 }];
    await finishSentRefunds(50, after(11));
    expect(db.notes).toEqual([{ id: "note1", status: "applied", total: 1000 }]);
  });

  it("never credits more than this refund left owing", async () => {
    db.refunds = [sent(work({ credit_minor: 0 }))]; // an overpayment that went back
    await finishSentRefunds(50, after(11));
    expect(db.notes).toEqual([]);
    expect(refundedEvents()).toBe(1);
  });

  it("removes the row that only carried the work of a gift card refund", async () => {
    db.refunds = [sent(work({ credit: false }), { provider: "gift_card" })];
    await finishSentRefunds(50, after(11));
    expect(db.refunds).toEqual([]);
    expect(refundedEvents()).toBe(1);
  });

  it("leaves refunds alone that failed or are not answered yet", async () => {
    db.refunds = [sent(work(), { status: "failed" }), sent(work(), { id: "r2", status: "unknown" })];
    expect(await finishSentRefunds(50, after(60))).toEqual({ checked: 0, finished: 0 });
  });

  it("tells the team once when it keeps failing, and stops in the end", async () => {
    db.refunds = [sent(work({ credit: false }))];
    invoices.recomputeInvoiceStatus.mockRejectedValue(new Error("down"));
    let at = 0;
    for (let i = 0; i < 14; i++) await finishSentRefunds(50, after((at += 60_000)));
    expect(refunds()[0].tries).toBe(10);
    expect(notify.notifyTeam).toHaveBeenCalledOnce();
    invoices.recomputeInvoiceStatus.mockResolvedValue("refunded");
  });
});

describe("claimBeforeSend", () => {
  const open = (w: RefundFollowUp) => sent(w, { status: "open", refund_ref: null });

  it("records the amount when the request died before it did, once", async () => {
    db.refunded = 0;
    db.refunds = [open(work({ claimed: false }))];
    expect(await claimBeforeSend(refunds()[0])).toBe(true);
    expect(await claimBeforeSend(refunds()[0])).toBe(true);
    expect(db.refunded).toBe(1000);
  });

  it("refuses when the payment was refunded another way meanwhile", async () => {
    db.refunded = 400;
    db.refunds = [open(work({ claimed: false }))];
    expect(await claimBeforeSend(refunds()[0])).toBe(false);
    expect(db.refunded).toBe(400);
  });

  it("has nothing to add for rows without the note, or for other kinds of refund", async () => {
    db.refunded = 0;
    db.refunds = [{ ...open(work()), followup: null }];
    expect(await claimBeforeSend(refunds()[0])).toBe(true);
    expect(await claimBeforeSend({ ...refunds()[0], source_kind: "deposit", refund_key: "deposit:d1:x" })).toBe(true);
    expect(db.refunded).toBe(0);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two workers can resume the same cancelled hire. Only the one that wins the lease may refund; the loser must not
 * issue a credit note (its refund would come back 0, look like a part refund, and leave the invoice un-voided).
 */
const st = vi.hoisted(() => ({ leaseWon: true, sql: [] as string[] }));
const db = vi.hoisted(() => ({
  query: vi.fn(async (sql: string) => {
    st.sql.push(sql);
    if (sql.includes("SET updated_at = NOW() WHERE id = $1 AND user_id = $2 AND refund_status = 'refunding' AND updated_at < $3")) return st.leaseWon ? [{ id: "h1" }] : [];
    return [];
  }),
  queryOne: vi.fn(async () => ({ number: "HIRE-1", invoice_id: "inv1", kept_minor: "0" })),
  transaction: vi.fn(),
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
}));
vi.mock("@/lib/dsql", () => db);
const money = vi.hoisted(() => ({ getInvoice: vi.fn(async () => ({ id: "inv1", paid_minor: 100_00, total_minor: 100_00, items: [{ tax_rate_bp: 0 }] })) }));
vi.mock("@/lib/money/invoices", () => money);
const billing = vi.hoisted(() => ({
  refundInvoice: vi.fn(async () => 100_00),
  undoSale: vi.fn(async () => undefined),
  creditDown: vi.fn(async () => undefined),
  issueInvoice: vi.fn(),
  voidUnpaid: vi.fn(),
}));
vi.mock("../billing", () => billing);
vi.mock("../deposits", () => ({ depositFor: vi.fn(), ensureDeposit: vi.fn(), releaseDeposit: vi.fn() }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/calendar/booking", () => ({ orgTimezone: vi.fn(async () => "UTC") }));
vi.mock("@/lib/docs/numbering", () => ({ nextDocNumber: vi.fn(async () => "HIRE-1") }));
vi.mock("@/lib/money/workspace-currency", () => ({ resolveCurrency: async (_d: string, c?: string | null) => c ?? "USD" }));

import { finishRefund } from "../hire";

beforeEach(() => {
  st.sql = [];
  st.leaseWon = true;
});

describe("finishRefund", () => {
  it("the worker that wins the lease refunds and voids", async () => {
    await finishRefund("org", "h1");
    expect(billing.refundInvoice).toHaveBeenCalledTimes(1);
    expect(billing.undoSale).toHaveBeenCalledTimes(1);
    expect(billing.creditDown).not.toHaveBeenCalled();
    expect(st.sql.some((q) => q.includes("SET refund_status = $3"))).toBe(true);
  });

  it("the worker that loses the lease does nothing: no refund, no credit note, no status change", async () => {
    st.leaseWon = false;
    await finishRefund("org", "h1");
    expect(billing.refundInvoice).not.toHaveBeenCalled();
    expect(billing.undoSale).not.toHaveBeenCalled();
    expect(billing.creditDown).not.toHaveBeenCalled();
    expect(st.sql.some((q) => q.includes("SET refund_status = $3"))).toBe(false);
  });

  it("the lease only takes a refund nobody has touched for fifteen minutes", async () => {
    await finishRefund("org", "h1", { now: new Date("2026-01-01T10:00:00Z") });
    const claim = db.query.mock.calls.find((c) => String(c[0]).includes("updated_at < $3")) as unknown as [string, unknown[]];
    expect(claim[1]).toEqual(["h1", "org", "2026-01-01T09:45:00.000Z"]);
  });

  it("the worker that just won the claim goes straight on, with no lease to take", async () => {
    await finishRefund("org", "h1", { claimed: true });
    expect(st.sql.some((q) => q.includes("updated_at < $3"))).toBe(false);
    expect(billing.refundInvoice).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the hire is not waiting for a refund", async () => {
    db.queryOne.mockResolvedValueOnce(null as never);
    await finishRefund("org", "h1");
    expect(billing.refundInvoice).not.toHaveBeenCalled();
  });
});

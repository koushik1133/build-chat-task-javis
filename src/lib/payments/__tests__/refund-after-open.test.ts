import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>();
const queryOne = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/dsql", () => ({
  query: (...a: [string, unknown[]?]) => query(...a),
  queryOne: (...a: [string, unknown[]?]) => queryOne(...a),
  withRetry: (fn: () => unknown) => fn(),
  transaction: vi.fn(),
}));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
vi.mock("../notify", () => ({ notifyTeam: vi.fn() }));
vi.mock("@/lib/log/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
const providerRefund = vi.fn<(...a: unknown[]) => Promise<{ status: "succeeded" | "pending"; refundRef: string }>>(async () => ({ status: "succeeded", refundRef: "re_1" }));
vi.mock("../resolve", () => ({
  isOnlineProvider: () => true,
  providerForAccount: vi.fn(async () => ({ provider: { id: "stripe", refund: (...a: unknown[]) => providerRefund(...a), referenceOf: vi.fn() }, accountId: "acct", mode: "live" })),
}));

import { refundOnce } from "../refunds";

const input = { dataId: "org", key: "payment:p1:0", source: { kind: "invoice" as const, id: "p1" }, invoiceId: "inv1", accountId: "acct", providerId: "stripe", providerRef: "pi_1", amountMinor: 4000, currency: "USD" };
const row = (over: Record<string, unknown> = {}) => ({ id: "r1", user_id: "org", refund_key: input.key, provider: "stripe", provider_ref: "pi_1", amount_minor: "4000", currency: "USD", status: "open", error: null, attempts: 1, invoice_id: "inv1", source_id: "p1", source_kind: "invoice", payment_account_id: "acct", ...over });

beforeEach(() => {
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset().mockResolvedValue(null);
  providerRefund.mockClear().mockResolvedValue({ status: "succeeded", refundRef: "re_1" });
});

describe("refundOnce afterOpen", () => {
  it("runs after the open row is written and before the provider is asked", async () => {
    const order: string[] = [];
    query.mockImplementation(async (sql) => {
      if (/^\s*INSERT INTO payment_refunds/.test(sql)) {
        order.push("row");
        return [row()];
      }
      return [];
    });
    providerRefund.mockImplementation(async () => {
      order.push("provider");
      return { status: "succeeded", refundRef: "re_1" };
    });
    const out = await refundOnce({ ...input, afterOpen: async () => void order.push("afterOpen") });
    expect(order).toEqual(["row", "afterOpen", "provider"]);
    expect(out).toEqual({ outcome: "succeeded", refundRef: "re_1" });
  });

  it("when it throws, nothing is sent and the new row is ended so no sweep sends it", async () => {
    query.mockImplementation(async (sql) => (/^\s*INSERT INTO payment_refunds/.test(sql) ? [row()] : []));
    await expect(refundOnce({ ...input, afterOpen: async () => { throw new Error("Payment changed while refunding"); } })).rejects.toThrow("Payment changed");
    expect(providerRefund).not.toHaveBeenCalled();
    const end = query.mock.calls.find(([sql]) => /SET status = 'failed'/.test(sql));
    expect(end).toBeTruthy();
    expect(end![1]).toEqual(["r1", "refused:1 claim"]);
  });

  it("a row an earlier try may have sent is released for the sweep, not marked failed", async () => {
    // The key already exists, still unknown: this call takes it over and asks the provider with `resume`.
    query.mockImplementation(async (sql) => {
      if (/^\s*INSERT INTO payment_refunds/.test(sql)) return [];
      return [];
    });
    queryOne.mockImplementation(async (sql) => {
      if (/FROM payment_refunds WHERE user_id/.test(sql)) return row({ status: "unknown", claimed_at: new Date(0).toISOString() });
      if (/UPDATE payment_refunds SET attempts/.test(sql)) return row({ status: "unknown", attempts: 2 });
      return null;
    });
    await expect(refundOnce({ ...input, afterOpen: async () => { throw new Error("claim failed"); } })).rejects.toThrow("claim failed");
    expect(providerRefund).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([sql]) => /SET status = 'failed'/.test(sql))).toBe(false);
    expect(query.mock.calls.some(([sql]) => /SET claimed_at = NULL/.test(sql))).toBe(true);
  });

  it("works without it, as before", async () => {
    query.mockImplementation(async (sql) => (/^\s*INSERT INTO payment_refunds/.test(sql) ? [row()] : []));
    expect((await refundOnce(input)).outcome).toBe("succeeded");
  });
});

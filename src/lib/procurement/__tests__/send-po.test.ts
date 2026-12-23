import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>();
const queryOne = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/dsql", () => ({ query: (...a: [string, unknown[]?]) => query(...a), queryOne: (...a: [string, unknown[]?]) => queryOne(...a) }));
const enqueue = vi.fn(async () => undefined);
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: (...a: unknown[]) => enqueue(...(a as [])) }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));

import { sendPurchaseOrder } from "../purchase-orders";

let supplierEmail: string | null = null;
const row = () => ({ id: "po1", user_id: "org", supplier_id: "s1", supplier_name: "Kiln", supplier_email: supplierEmail, number: "PO-000001", status: "draft", items: JSON.stringify([{ description: "Clay", qty: 1, unit_minor: 100 }]), subtotal_minor: "100", tax_minor: "0", total_minor: "100", currency: "USD", expected_at: null, notes: null, sent_at: null, received_at: null, created_at: "2026-03-01T00:00:00Z", updated_at: "2026-03-01T00:00:00Z" });
const markedSent = () => query.mock.calls.some(([sql]) => /UPDATE purchase_orders SET status/.test(sql));

beforeEach(() => {
  supplierEmail = null;
  query.mockReset().mockResolvedValue([]);
  queryOne.mockReset().mockImplementation(async (sql) => (/purchase_orders/.test(sql) ? row() : null));
  enqueue.mockClear();
});

describe("sending a purchase order", () => {
  it("marks an order for a supplier with no email as sent, without emailing anyone", async () => {
    const out = await sendPurchaseOrder("org", "po1");
    expect(out.to).toBe("");
    expect(markedSent()).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("saves a typed address to a supplier with no email and sends there, when the screen allows it", async () => {
    query.mockImplementation(async (sql) => (/UPDATE suppliers/.test(sql) ? [{ id: "s1" }] : []));
    const out = await sendPurchaseOrder("org", "po1", { to: " orders@kiln.example " }, { newSupplierEmail: true });
    expect(out).toMatchObject({ to: "orders@kiln.example", savedToSupplier: true });
    const save = query.mock.calls.find(([sql]) => /UPDATE suppliers/.test(sql));
    expect(save?.[0]).toMatch(/email IS NULL OR TRIM\(email\) = ''/);
    expect(save?.[1]).toEqual(["s1", "org", "orders@kiln.example"]);
    expect(enqueue).toHaveBeenCalledWith("org", expect.objectContaining({ recipient: "orders@kiln.example" }));
  });

  it.each(["a@kiln.example,b@evil.example", "a@kiln.example\r\nBcc: b@evil.example", "Kiln <a@kiln.example>", "a@kiln.example; b@evil.example", "not-an-address"])(
    "refuses %j as a supplier address and sends nothing",
    async (to) => {
      await expect(sendPurchaseOrder("org", "po1", { to }, { newSupplierEmail: true })).rejects.toThrow(/one email address/i);
      expect(query).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    }
  );

  it("sends nothing when the supplier gained an address in the meantime", async () => {
    await expect(sendPurchaseOrder("org", "po1", { to: "orders@kiln.example" }, { newSupplierEmail: true })).rejects.toThrow(/could not be saved/i);
    expect(markedSent()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("will not email an address the supplier record does not hold", async () => {
    await expect(sendPurchaseOrder("org", "po1", { to: "someone@example.test" })).rejects.toThrow(/add this address/i);
    supplierEmail = "orders@kiln.example";
    await expect(sendPurchaseOrder("org", "po1", { to: "someone@example.test" }, { newSupplierEmail: true })).rejects.toThrow(/supplier's email/i);
    expect(markedSent()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

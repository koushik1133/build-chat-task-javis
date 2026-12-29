import { beforeEach, describe, expect, it, vi } from "vitest";

/** SEC: credit notes and refunds must stay inside the org and inside the invoice's totals. */
const db = vi.hoisted(() => ({
  query: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown[]>>(async () => []),
  queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>(async () => null),
  withRetry: vi.fn(async <T,>(fn: () => Promise<T>) => fn()),
}));
vi.mock("@/lib/dsql", () => ({
  ...db,
  // Inside a transaction the same stubs answer: one row for reads and the invoice row lock, rows for writes.
  transaction: async (fn: (c: { query: (sql: string, p?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<void>) =>
    fn({
      query: async (sql: string, p?: unknown[]) => {
        if (!sql.startsWith("SELECT") && !sql.startsWith("UPDATE invoices SET updated_at = updated_at")) return { rows: (await db.query(sql, p)) ?? [] };
        const row = await db.queryOne(sql, p);
        return { rows: row ? [row] : [] };
      },
    }),
}));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));
vi.mock("@/lib/docs/numbering", () => ({ nextDocNumber: vi.fn(async () => "CN-1") }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
// Like the real sender: it writes the open refund row, calls `afterOpen`, and only then asks the provider.
const events = vi.hoisted(() => [] as string[]);
const refund = vi.hoisted(() =>
  vi.fn(async (input: { afterOpen?: () => Promise<void> }) => {
    events.push("opened");
    await input.afterOpen?.();
    events.push("provider");
    return { refundRef: "re_1" };
  })
);
vi.mock("@/lib/payments/refunds", () => ({ refundOnce: refund }));
vi.mock("@/lib/money/settings", () => ({ getBillingSettings: vi.fn(async () => ({ credit_note_prefix: "CN", prices_include_tax: false, tax_rounding: "per_line" })) }));
vi.mock("@/lib/money/tax-rates", () => ({ resolveDocumentTotals: vi.fn(async (_d: string, items: Array<{ unit_price_minor?: number; quantity?: number; unit_minor?: number; qty?: number }>) => { const t = items.reduce((a, i) => a + (i.unit_price_minor ?? i.unit_minor ?? 0) * (i.quantity ?? i.qty ?? 1), 0); return { subtotal_minor: t, tax_minor: 0, total_minor: t, breakdown: [] }; }) }));
vi.mock("@/lib/payment-plans/plans", () => ({ reconcilePlan: vi.fn(async () => undefined) }));
vi.mock("@/lib/payments/holds", () => ({ checkOverpayment: vi.fn(async () => undefined), openHoldTotal: vi.fn(async () => 0) }));
vi.mock("@/lib/payments/notify", () => ({ notifyTeam: vi.fn(async () => undefined) }));

const invoices = vi.hoisted(() => ({
  getInvoice: vi.fn<(d: string, id: string) => Promise<unknown>>(async () => null),
  listPayments: vi.fn<(id: string) => Promise<unknown[]>>(async () => []),
  recomputeInvoiceStatus: vi.fn(async () => "paid"),
}));
vi.mock("@/lib/money/invoices", () => invoices);

import { createCreditNote, issueCreditNote, refundCreditLines, refundPayment } from "@/lib/money/credit-notes";
import { computeTotals } from "@/lib/money/items";

const item = { description: "Work", quantity: 1, unit_price_minor: 300 };
const inv = { id: "inv1", number: "INV-1", status: "sent", items: [item], contact_id: "c-own", currency: "USD", total_minor: 1000 };

function cnRow(over: Record<string, unknown> = {}) {
  return { id: "cn1", invoice_id: "inv1", invoice_number: "INV-1", contact_id: "c-own", contact_name: "Own", contact_email: null, number: "CN-1", items: JSON.stringify([item]), subtotal_minor: 300, tax_minor: 0, total_minor: 300, tax_breakdown: "[]", currency: "USD", reason: null, status: "draft", issued_at: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", ...over };
}

describe("credit note guards", () => {
  beforeEach(() => {
    db.query.mockReset();
    db.queryOne.mockReset();
    invoices.getInvoice.mockReset();
    invoices.listPayments.mockReset();
    refund.mockClear();
    events.length = 0;
  });

  it("rejects a contact from another org even when an invoice is referenced", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    db.queryOne.mockResolvedValueOnce(null); // SELECT id FROM crm_contacts … user_id = org1 → none
    await expect(createCreditNote("org1", { invoice_id: "inv1", contact_id: "c-foreign" })).rejects.toThrow(/Contact not found/);
    expect(db.queryOne.mock.calls[0][0]).toMatch(/FROM crm_contacts WHERE id = \$1 AND user_id = \$2/);
    expect(db.queryOne.mock.calls[0][1]).toEqual(["c-foreign", "org1"]);
    expect(db.query.mock.calls.filter(([sql]) => /INSERT INTO credit_notes/.test(sql))).toHaveLength(0);
  });

  it("re-checks the invoice cap when issuing a draft (several drafts cannot each pass create-time)", async () => {
    db.queryOne.mockResolvedValueOnce(cnRow()); // getCreditNote
    db.queryOne.mockResolvedValueOnce(inv); // the invoice row, locked
    db.queryOne.mockResolvedValueOnce({ total: "800" }); // creditedAgainstInvoice (excluding cn1)
    await expect(issueCreditNote("org1", "cn1")).rejects.toThrow(/exceeds the invoice total/);
    expect(db.query.mock.calls.filter(([sql]) => /UPDATE credit_notes SET status/.test(sql))).toHaveLength(0);
    const sumCall = db.queryOne.mock.calls[2];
    expect(sumCall[0]).toMatch(/user_id = \$2/);
    expect(sumCall[1]).toEqual(["inv1", "org1", "cn1"]);
  });

  it("issues when the remaining headroom covers the note", async () => {
    db.queryOne.mockResolvedValueOnce(cnRow());
    invoices.getInvoice.mockResolvedValue(inv);
    db.queryOne.mockResolvedValueOnce(inv);
    db.queryOne.mockResolvedValueOnce({ total: "700" });
    db.query.mockResolvedValueOnce([{ id: "cn1" }]); // flip
    db.queryOne.mockResolvedValueOnce(cnRow({ status: "applied" }));
    await expect(issueCreditNote("org1", "cn1")).resolves.toMatchObject({ status: "applied" });
  });

  it("refund: credit note must belong to the same invoice and cap the amount", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    const payment = { id: "p1", provider: "simulated", provider_ref: "pi_1", amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 0 };
    invoices.listPayments.mockResolvedValue([payment]);
    db.queryOne.mockResolvedValueOnce(cnRow({ status: "applied", invoice_id: "inv-other" }));
    await expect(refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 100, credit_note_id: "cn1" })).rejects.toThrow(/different invoice/);
    db.queryOne.mockResolvedValueOnce(cnRow({ status: "applied", total_minor: 300 }));
    await expect(refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 500, credit_note_id: "cn1" })).rejects.toThrow(/exceeds the credit note total/);
    expect(refund).not.toHaveBeenCalled();
  });

  it("refund: never more than the payment's refundable remainder", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    invoices.listPayments.mockResolvedValue([{ id: "p1", provider: "simulated", provider_ref: "pi_1", amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 900 }]);
    await expect(refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 101 })).rejects.toThrow(/exceeds the refundable amount/);
    expect(refund).not.toHaveBeenCalled();
  });

  it("refund: the claim on the payment row is made once the open refund row exists, before the provider is asked", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    const payment = { id: "p1", provider: "simulated", provider_ref: "pi_1", amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 100 };
    invoices.listPayments.mockResolvedValue([payment]);
    db.query.mockImplementation(async (sql: string) => {
      if (/SET refunded_minor = COALESCE\(refunded_minor, 0\) \+ \$2/.test(sql)) {
        events.push("claim");
        return [{ id: "p1" }];
      }
      return [];
    });
    const out = await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 200, also_credit: false });
    expect(out.refund_ref).toBe("re_1");
    // The books read the open refund row to tell a refund in flight from one that is done: the amount is never
    // recorded on the payment before that row is there.
    expect(events).toEqual(["opened", "claim", "provider"]);
    const claim = db.query.mock.calls.find(([sql]) => /refunded_minor = COALESCE\(refunded_minor, 0\) \+ \$2/.test(sql));
    expect(claim?.[0]).toMatch(/COALESCE\(refunded_minor, 0\) = \$3/);
    expect(claim?.[1]).toEqual(["p1", 200, 100]);
    expect(db.query.mock.calls.some(([sql, p]) => /SET refund_ref = \$2/.test(sql) && JSON.stringify(p) === JSON.stringify(["p1", "re_1", 300]))).toBe(true);
  });

  it("refund: a sender that opens no row still gets the amount recorded, after its answer", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    invoices.listPayments.mockResolvedValue([{ id: "p1", provider: "stripe", provider_ref: "cs_1", amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 0 }]);
    refund.mockImplementationOnce(async () => {
      events.push("provider");
      return { refundRef: "re_9" };
    });
    db.query.mockImplementation(async (sql: string) => {
      if (/SET refunded_minor = COALESCE\(refunded_minor, 0\) \+ \$2/.test(sql)) events.push("claim");
      return /RETURNING id/.test(sql) ? [{ id: "p1" }] : [];
    });
    await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 200, also_credit: false });
    expect(events).toEqual(["provider", "claim"]);
  });

  it("refund: a payment taken in cash is claimed before anything else (nothing is in flight)", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    invoices.listPayments.mockResolvedValue([{ id: "p1", provider: "cash", provider_ref: null, amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 0 }]);
    refund.mockImplementationOnce(async () => {
      events.push("provider");
      return { refundRef: "manual_1" };
    });
    db.query.mockImplementation(async (sql: string) => {
      if (/SET refunded_minor = COALESCE\(refunded_minor, 0\) \+ \$2/.test(sql)) events.push("claim");
      return /RETURNING id/.test(sql) ? [{ id: "p1" }] : [];
    });
    await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 200, also_credit: false });
    expect(events).toEqual(["claim", "provider"]);
  });

  it("refund: a lost claim race never reaches the provider", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    invoices.listPayments.mockResolvedValue([{ id: "p1", provider: "simulated", provider_ref: "pi_1", amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 0 }]);
    db.query.mockResolvedValueOnce([]); // claim matched 0 rows
    await expect(refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 200 })).rejects.toThrow(/Payment changed while refunding/);
    expect(events).toEqual(["opened"]);
  });

  it("refund: a provider failure releases the claim so the amount stays refundable", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    invoices.listPayments.mockResolvedValue([{ id: "p1", provider: "stripe", provider_ref: "cs_1", amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 100 }]);
    db.query.mockImplementation(async (sql: string) => (/UPDATE invoice_payments SET refunded_minor/.test(sql) ? [{ id: "p1" }] : []));
    refund.mockImplementationOnce(async (input: { afterOpen?: () => Promise<void> }) => {
      await input.afterOpen?.();
      throw new Error("Stripe refunds are not wired yet");
    });
    await expect(refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 200 })).rejects.toThrow(/not wired/);
    const [releaseSql, releaseParams] = db.query.mock.calls.filter(([sql]) => /UPDATE invoice_payments SET refunded_minor/.test(sql))[1];
    expect(releaseSql).toMatch(/SET refunded_minor = COALESCE\(refunded_minor, 0\) - \$2/);
    expect(releaseParams).toEqual(["p1", 200, 300]);
    expect(db.query.mock.calls.some(([sql]) => /credit_notes SET status = 'refunded'/.test(sql))).toBe(false);
  });

  it("refund: a refusal before anything was claimed has nothing to release", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    invoices.listPayments.mockResolvedValue([{ id: "p1", provider: "stripe", provider_ref: "cs_1", amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 0 }]);
    refund.mockRejectedValueOnce(new Error("busy"));
    await expect(refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 200 })).rejects.toThrow(/busy/);
    expect(db.query.mock.calls.some(([sql]) => /refunded_minor = COALESCE\(refunded_minor, 0\) -/.test(sql))).toBe(false);
  });

  it("rejects a credit note in a different currency than the invoice", async () => {
    invoices.getInvoice.mockResolvedValue(inv);
    await expect(createCreditNote("org1", { invoice_id: "inv1", currency: "EUR" })).rejects.toThrow(/currency EUR does not match invoice currency USD/);
    expect(db.query.mock.calls.filter(([sql]) => /INSERT INTO credit_notes/.test(sql))).toHaveLength(0);
  });
});


/* ─── a refund that credits what it gives back ─────────────────────────────── */

describe("refund that also credits", () => {
  const sale = (over: Record<string, unknown> = {}) => ({
    id: "inv1", number: "INV-1", status: "paid", currency: "USD", total_minor: 1000, subtotal_minor: 1000, tax_minor: 0, paid_minor: 1000, credited_minor: 0, contact_id: "c-own",
    items: [{ description: "Order", quantity: 1, unit_price_minor: 1000 }], ...over,
  });
  const payment = (over: Record<string, unknown> = {}) => ({ id: "p1", provider: "cash", provider_ref: null, amount_minor: 1000, currency: "USD", status: "succeeded", refunded_minor: 0, ...over });

  /** Wires the mocks by what is asked, not by the order it is asked in. `after` is the payment as it stands once refunded. */
  function wire(o: { invoice: ReturnType<typeof sale>; pay: ReturnType<typeof payment>; refunded: number; shop?: boolean }) {
    const inserts: unknown[][] = [];
    invoices.getInvoice.mockResolvedValue(o.invoice);
    invoices.listPayments.mockResolvedValueOnce([o.pay]).mockResolvedValue([{ ...o.pay, refunded_minor: Number(o.pay.refunded_minor) + o.refunded }]);
    db.queryOne.mockImplementation(async (sql: string) => {
      if (/FROM orders WHERE invoice_id/.test(sql)) return o.shop ? { id: "o1" } : null;
      if (/FROM credit_notes n/.test(sql)) {
        const row = inserts[inserts.length - 1];
        return row ? cnRow({ id: row[0], invoice_id: "inv1", total_minor: row[8], status: "draft", items: row[5], currency: "USD" }) : null;
      }
      if (/UPDATE invoices SET updated_at = updated_at/.test(sql)) return { status: "paid", total_minor: String(o.invoice.total_minor), currency: "USD", contact_id: "c-own" };
      if (/SUM\(total_minor\) AS total FROM credit_notes/.test(sql)) return { total: null };
      return null;
    });
    db.query.mockImplementation(async (sql: string, p?: unknown[]) => {
      if (/INSERT INTO credit_notes/.test(sql)) inserts.push(p ?? []);
      if (/UPDATE invoice_payments SET refunded_minor = COALESCE\(refunded_minor, 0\) \+/.test(sql) || /UPDATE credit_notes SET status = \$3/.test(sql)) return [{ id: "x" }];
      return [];
    });
    return inserts;
  }

  it("a shop order refund is credited by default: the sale comes out of the books and the customer owes nothing", async () => {
    const inserts = wire({ invoice: sale(), pay: payment(), refunded: 1000, shop: true });
    const out = await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 1000 });
    expect(inserts).toHaveLength(1);
    expect(inserts[0][2]).toBe("inv1");
    expect(inserts[0][8]).toBe(1000);
    expect(out.credit_note).toEqual({ id: expect.any(String), number: "CN-1", total_minor: 1000 });
  });

  it("anything else is credited only when asked (it may be a refund the customer still owes)", async () => {
    let inserts = wire({ invoice: sale(), pay: payment(), refunded: 1000 });
    await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 1000 });
    expect(inserts).toHaveLength(0);

    db.query.mockReset();
    db.queryOne.mockReset();
    invoices.listPayments.mockReset();
    inserts = wire({ invoice: sale(), pay: payment(), refunded: 1000 });
    const out = await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 1000, also_credit: true });
    expect(inserts).toHaveLength(1);
    expect(out.credit_note?.total_minor).toBe(1000);
  });

  it("also_credit false keeps even a shop order owing", async () => {
    const inserts = wire({ invoice: sale(), pay: payment(), refunded: 1000, shop: true });
    const out = await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 1000, also_credit: false });
    expect(inserts).toHaveLength(0);
    expect(out.credit_note).toBeNull();
  });

  it("a part refund credits just that part, as one line", async () => {
    const inserts = wire({ invoice: sale(), pay: payment(), refunded: 400, shop: true });
    const out = await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 400 });
    expect(inserts).toHaveLength(1);
    expect(inserts[0][8]).toBe(400);
    expect(JSON.parse(String(inserts[0][5]))).toEqual([{ description: "Refund on invoice INV-1", qty: 1, unit_minor: 400, tax_rate_bp: 0 }]);
    expect(out.credit_note?.total_minor).toBe(400);
  });

  it("money paid beyond the invoice that goes back is not credited (the invoice never owed it)", async () => {
    // 500 was paid on a 300 invoice; 200 goes back: the invoice is still covered, so there is nothing to credit.
    const inserts = wire({ invoice: sale({ total_minor: 300, paid_minor: 500, items: [{ description: "Work", quantity: 1, unit_price_minor: 300 }] }), pay: payment({ amount_minor: 500 }), refunded: 200, shop: true });
    const out = await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 200 });
    expect(inserts).toHaveLength(0);
    expect(out.credit_note).toBeNull();
  });

  it("a refund tied to a credit note the person picked does not write a second one", async () => {
    const inserts = wire({ invoice: sale(), pay: payment(), refunded: 300, shop: true });
    db.queryOne.mockImplementationOnce(async () => cnRow({ status: "applied", total_minor: 300 }));
    await refundPayment("org1", "inv1", { paymentId: "p1", amount_minor: 300, credit_note_id: "cn1" });
    expect(inserts).toHaveLength(0);
  });
});

describe("refundCreditLines", () => {
  const taxed = { subtotal_minor: 10_000, tax_minor: 2_000 };

  it("credits exactly the amount, split into net and tax at the invoice's own rate", () => {
    for (const gross of [12_000, 6_000, 3_333, 1, 999]) {
      const lines = refundCreditLines(taxed, gross, "Refund", false);
      expect(computeTotals(lines).total_minor).toBe(gross);
    }
    const [line] = refundCreditLines(taxed, 6_000, "Refund", false);
    expect(line).toMatchObject({ unit_minor: 5_000, tax_rate_bp: 2_000 });
  });

  it("is one untaxed line when the invoice has no tax", () => {
    expect(refundCreditLines({ subtotal_minor: 500, tax_minor: 0 }, 250, "Refund", false)).toEqual([{ description: "Refund", qty: 1, unit_minor: 250, tax_rate_bp: 0 }]);
  });

  it("lets the tax come out of the amount when prices include tax", () => {
    expect(refundCreditLines(taxed, 6_000, "Refund", true)).toEqual([{ description: "Refund", qty: 1, unit_minor: 6_000, tax_rate_bp: 2_000 }]);
  });
});

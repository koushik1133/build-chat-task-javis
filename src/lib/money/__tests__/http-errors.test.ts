import { afterEach, describe, expect, it, vi } from "vitest";
import { errorResponse } from "@/lib/money/http";

describe("errorResponse", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never shows the text of a database error (it names tables and columns)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unique = Object.assign(new Error('duplicate key value violates unique constraint "invoice_payments_ref_key_idx"'), { code: "23505" });
    const res = errorResponse(unique, "test");
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/invoice_payments|duplicate key/);
    const column = Object.assign(new Error('column "receipt_sent_at" of relation "invoice_payments" does not exist'), { code: "42703" });
    expect(errorResponse(column, "test").status).toBe(500);
  });

  it("still tells people what they did wrong", async () => {
    const res = errorResponse(new Error("That is more than the balance. At most $5.00 is owed on this invoice."), "test");
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toMatch(/more than the balance/);
    expect(errorResponse(new Error("Invoice not found"), "test").status).toBe(404);
  });
});

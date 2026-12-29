/** Unbilled time and expenses on an invoice: all of it or none of it, once, and never so much that the lines are lost. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { InvoiceDTO } from "@/lib/money/invoices";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sleep, sql, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

type Res = { invoice: InvoiceDTO; attached: { expenses: number; time_entries: number }; detail?: string };

describeDb("billing unbilled work", () => {
  let org: TestOrg;

  const line = (n: number) => ({ description: `Line ${n}`, qty: 1, unit_minor: 100, tax_rate_bp: 0 });
  async function invoice(lines = 0): Promise<string> {
    const { createInvoice } = await import("@/lib/money/invoices");
    return (await createInvoice(org.dataId, { currency: "USD", items: Array.from({ length: lines }, (_, i) => line(i)) })).id;
  }
  async function time(n: number, description = "Work"): Promise<string[]> {
    const ids = Array.from({ length: n }, () => randomUUID());
    await sql(
      `INSERT INTO time_entries (id, user_id, description, started_at, ended_at, minutes, rate_minor, currency, billable) SELECT x, $1, $3, '2026-02-03T09:00:00Z', '2026-02-03T10:00:00Z', 60, 12000, 'USD', TRUE FROM unnest($2::text[]) AS x`,
      [org.dataId, ids, description]
    );
    return ids;
  }
  async function expense(description: string): Promise<string> {
    const id = randomUUID();
    await sql(`INSERT INTO expenses (id, user_id, vendor, description, amount_minor, currency, billable) VALUES ($1, $2, 'Depot', $3, 500, 'USD', TRUE)`, [id, org.dataId, description]);
    return id;
  }
  async function add(id: string, json: { expenseIds?: string[]; timeEntryIds?: string[] }, expected: number | number[] = 200) {
    const r = await import("@/app/api/invoices/[id]/billables/route");
    return api<Res>(r.POST, `/api/invoices/${id}/billables`, { json, params: { id }, expect: expected });
  }
  const read = async (id: string) => (await (await import("@/lib/money/invoices")).getInvoice(org.dataId, id)) as InvoiceDTO;
  const billedOn = async (ids: string[]) => (await sql<{ i: string | null }>(`SELECT invoice_id AS i FROM time_entries WHERE id = ANY($1) UNION ALL SELECT invoice_id FROM expenses WHERE id = ANY($1)`, [ids])).map((r) => r.i);

  beforeAll(async () => {
    org = await createTestOrg("billables");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("shortens long descriptions, so the invoice reads back with every line", async () => {
    const id = await invoice(1);
    const t = await time(1, "t".repeat(2000));
    const e = await expense("e".repeat(2000));
    const res = await add(id, { timeEntryIds: t, expenseIds: [e] });
    expect(res.body.attached).toEqual({ expenses: 1, time_entries: 1 });
    const inv = await read(id);
    expect(inv.items).toHaveLength(3);
    expect(inv.items[2].description).toMatch(/… \(2026-02-03\) · 1 h @ 120\.00 USD\/h$/);
    expect(inv.total_minor).toBe(100 + 500 + 12_000);
    expect(await billedOn([...t, e])).toEqual([id, id]);
  });

  it("holds 200 lines and refuses more, leaving the work unbilled", async () => {
    const id = await invoice(150);
    const t = await time(51);
    const no = await add(id, { timeEntryIds: t }, 400);
    expect(no.body.detail).toContain("200 lines at most");
    expect((await read(id)).items).toHaveLength(150);
    expect(new Set(await billedOn(t))).toEqual(new Set([null]));
    await add(id, { timeEntryIds: t.slice(0, 50) });
    expect((await read(id)).items).toHaveLength(200);
  });

  it("bills the same work once when two invoices ask for it at once", async () => {
    const [a, b] = [await invoice(), await invoice()];
    const t = await time(20);
    const res = await Promise.all([add(a, { timeEntryIds: t }, [200, 400]), add(b, { timeEntryIds: [...t].reverse() }, [200, 400])]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await read(a)).items.length + (await read(b)).items.length).toBe(20);
    expect(new Set(await billedOn(t)).size).toBe(1);
  });

  it("keeps the lines of both when two people add different work to one invoice at once", async () => {
    const id = await invoice(1);
    const [t1, t2] = [await time(2), await time(3)];
    await Promise.all([add(id, { timeEntryIds: t1 }), add(id, { timeEntryIds: t2 })]);
    const inv = await read(id);
    expect(inv.items).toHaveLength(6);
    expect(inv.total_minor).toBe(100 + 5 * 12_000);
  });

  it("never bills an expense in the wrong currency when its currency changes meanwhile", async () => {
    const id = await invoice();
    const e = await expense("Paint");
    const { transaction } = await import("@/lib/dsql");
    let adding: ReturnType<typeof add> | undefined;
    // Someone is saving the expense in another currency: billing still reads the old one, then waits for this save.
    await transaction(async (c) => {
      await c.query(`UPDATE expenses SET currency = 'EUR' WHERE id = $1`, [e]);
      adding = add(id, { expenseIds: [e] }, 400);
      await sleep(400);
    });
    expect((await adding)?.body.detail).toContain("Currency mismatch");
    expect((await read(id)).items).toHaveLength(0);
    expect(await billedOn([e])).toEqual([null]);
  });

  async function edit(id: string, json: Record<string, unknown>, expected: number) {
    const r = await import("@/app/api/invoices/[id]/route");
    return api<{ invoice: InvoiceDTO; detail?: string }>(r.PATCH, `/api/invoices/${id}`, { method: "PATCH", json, params: { id }, expect: expected });
  }

  it("refuses an edit made from lines that have changed since, so work added meanwhile stays on the invoice", async () => {
    const id = await invoice(1);
    const opened = await read(id);
    const t = await time(2);
    await add(id, { timeEntryIds: t });
    const no = await edit(id, { items: [{ ...opened.items[0], description: "Typo fixed" }], expected_lines_version: opened.lines_version }, 400);
    expect(no.body.detail).toContain("Someone else changed the lines");
    const now = await read(id);
    expect(now.items).toHaveLength(3);
    expect(await billedOn(t)).toEqual([id, id]);
    await edit(id, { items: now.items.map((l, i) => (i === 0 ? { ...l, description: "Typo fixed" } : l)), expected_lines_version: now.lines_version }, 200);
    expect((await read(id)).items.map((l) => l.description)[0]).toBe("Typo fixed");
  });

  it("still saves an edit when only a payment came in since it was opened", async () => {
    const id = await invoice(2);
    await sql(`UPDATE invoices SET status = 'sent' WHERE id = $1`, [id]);
    const opened = await read(id);
    await sql(`INSERT INTO invoice_payments (id, invoice_id, provider, amount_minor, currency, status) VALUES ($1, $2, 'manual', 50, 'USD', 'succeeded')`, [randomUUID(), id]);
    await (await import("@/lib/money/invoices")).recomputeInvoiceStatus(id);
    expect((await read(id)).paid_minor).toBe(50);
    await edit(id, { items: [...opened.items, line(9)], expected_lines_version: opened.lines_version }, 200);
    expect((await read(id)).items).toHaveLength(3);
  });

  /** Bill the row in a transaction that is still open while `change` runs, so the change reads it as unbilled. */
  async function whileBilling<T>(table: "time_entries" | "expenses", rowId: string, invoiceId: string, change: () => Promise<T>): Promise<T> {
    const { transaction } = await import("@/lib/dsql");
    let changing: Promise<T> | undefined;
    await transaction(async (c) => {
      await c.query(`UPDATE ${table} SET invoice_id = $2 WHERE id = $1`, [rowId, invoiceId]);
      changing = change();
      await sleep(400);
    });
    return changing as Promise<T>;
  }
  const row = async (table: "time_entries" | "expenses", rowId: string) => (await sql<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = $1`, [rowId]))[0];

  it("refuses to change or delete a time entry that is being billed", async () => {
    const id = await invoice();
    const r = await import("@/app/api/time/[id]/route");
    for (const method of ["PATCH", "DELETE"] as const) {
      const [t] = await time(1);
      const res = await whileBilling("time_entries", t, id, () => api<{ detail?: string }>(r[method], `/api/time/${t}`, { method, ...(method === "PATCH" ? { json: { minutes: 5 } } : {}), params: { id: t }, expect: 400 }));
      expect(res.body.detail).toMatch(/invoiced/i);
      expect(await row("time_entries", t)).toMatchObject({ minutes: 60, invoice_id: id });
    }
  });

  it("refuses to change or delete an expense that is being billed", async () => {
    const id = await invoice();
    const r = await import("@/app/api/expenses/[id]/route");
    for (const method of ["PATCH", "DELETE"] as const) {
      const e = await expense("Paint");
      const res = await whileBilling("expenses", e, id, () => api<{ detail?: string }>(r[method], `/api/expenses/${e}`, { method, ...(method === "PATCH" ? { json: { amount_minor: 1 } } : {}), params: { id: e }, expect: 400 }));
      expect(res.body.detail).toMatch(/invoiced/i);
      const after = await row("expenses", e);
      expect([Number(after.amount_minor), after.invoice_id]).toEqual([500, id]);
    }
  });

  it("keeps the currency of billed time, and still saves its description", async () => {
    const id = await invoice();
    const [t] = await time(1);
    await add(id, { timeEntryIds: [t] });
    const r = await import("@/app/api/time/[id]/route");
    const patch = (json: Record<string, unknown>, expected: number) => api(r.PATCH, `/api/time/${t}`, { method: "PATCH", json, params: { id: t }, expect: expected });
    await patch({ currency: "EUR" }, 400);
    await patch({ description: "Site visit", currency: "USD" }, 200);
    expect(await row("time_entries", t)).toMatchObject({ currency: "USD", description: "Site visit", invoice_id: id });
  });

  it("leaves the work unbilled when the invoice cannot be saved", async () => {
    const id = await invoice();
    const t = await time(2);
    // More was paid than the new total: the invoice refuses the save after the work was claimed.
    await sql(`UPDATE invoices SET paid_minor = 999999 WHERE id = $1`, [id]);
    await add(id, { timeEntryIds: t }, 400);
    expect((await read(id)).items).toHaveLength(0);
    expect(await billedOn(t)).toEqual([null, null]);
  });
});

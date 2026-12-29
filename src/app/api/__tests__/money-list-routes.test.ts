import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { decodeCursor } from "@/lib/public-api/pagination";
import { appendPage, linkedRow, reloadLimit, withLinked } from "@/app/(app)/billing/list-paging";

/** What /billing and /finance ask of the quote and invoice lists: pages, and a light row for drop-downs. */

const m = vi.hoisted(() => ({ requireScope: vi.fn(), listQuotes: vi.fn(), listInvoices: vi.fn(), capabilities: vi.fn() }));
vi.mock("@/lib/auth/scope", async () => ({ ...(await vi.importActual<typeof import("@/lib/auth/scope")>("@/lib/auth/scope")), requireScope: m.requireScope }));
vi.mock("@/lib/money/quotes", () => ({ listQuotes: m.listQuotes, createQuote: vi.fn() }));
vi.mock("@/lib/money/invoices", () => ({ listInvoices: m.listInvoices, createInvoice: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null), withRetry: (fn: () => unknown) => fn(), isUndefinedColumn: () => false }));
vi.mock("@/lib/payments/resolve", () => ({ capabilities: m.capabilities }));

import { GET as quotes } from "../quotes/route";
import { GET as invoices } from "../invoices/route";

const get = (path: string) => new NextRequest(`http://x${path}`);
const doc = (n: number) => ({ id: `d${n}`, number: `INV-${n}`, status: "sent", contact_name: "Ana", contact_email: "a@x.io", items: [{ description: "work" }], notes: "private", created_at: new Date(Date.UTC(2026, 0, 100 - n)) });
const docs = (n: number) => Array.from({ length: n }, (_, i) => doc(i));

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.requireScope.mockResolvedValue({ dataId: "org-data" });
  m.capabilities.mockResolvedValue({ provider: "manual", ready: true });
});

describe.each([
  ["quotes", quotes, m.listQuotes],
  ["invoices", invoices, m.listInvoices],
] as const)("GET /api/%s", (key, GET, list) => {
  it("with no options answers as before", async () => {
    list.mockResolvedValue(docs(2));
    const body = await (await GET(get(`/api/${key}`))).json();
    expect(body[key]).toHaveLength(2);
    expect(body[key][0].items).toHaveLength(1);
    expect(body).not.toHaveProperty("next_cursor");
    expect(list).toHaveBeenCalledWith("org-data", { status: undefined });
  });

  it("returns one page and where the next one starts", async () => {
    list.mockResolvedValue(docs(3));
    const body = await (await GET(get(`/api/${key}?limit=2`))).json();
    expect(body[key].map((r: { id: string }) => r.id)).toEqual(["d0", "d1"]);
    expect(decodeCursor(body.next_cursor)).toMatchObject({ id: "d1" });
    expect(list.mock.calls[0][1]).toMatchObject({ limit: 3, cursor: null });

    list.mockResolvedValue(docs(1));
    const last = await (await GET(get(`/api/${key}?limit=2&cursor=${body.next_cursor}`))).json();
    expect(last.next_cursor).toBeNull();
    expect(list.mock.calls[1][1].cursor).toMatchObject({ id: "d1" });
  });

  it("refuses a cursor it did not issue", async () => {
    expect((await GET(get(`/api/${key}?cursor=%21%21`))).status).toBe(400);
    expect(list).not.toHaveBeenCalled();
  });

  it("sends a drop-down only what it shows", async () => {
    list.mockResolvedValue(docs(2));
    const body = await (await GET(get(`/api/${key}?view=picker`))).json();
    expect(body[key][0]).toEqual({ id: "d0", number: "INV-0", status: "sent", contact_name: "Ana" });
    expect(m.capabilities).not.toHaveBeenCalled();
  });

  it("checks the billing area for every shape, and reads nothing when refused", async () => {
    list.mockResolvedValue([]);
    for (const q of ["", "?view=picker", "?limit=5"]) await GET(get(`/api/${key}${q}`));
    expect(m.requireScope.mock.calls).toEqual([[{ area: "billing" }], [{ area: "billing" }], [{ area: "billing" }]]);
    list.mockClear();
    m.requireScope.mockRejectedValue(new Error("no"));
    for (const q of ["?view=picker", "?limit=5"]) expect((await GET(get(`/api/${key}${q}`))).ok).toBe(false);
    expect(list).not.toHaveBeenCalled();
  });
});

describe("billing list paging", () => {
  it("reloads as many rows as were on screen, within what the API gives at once", () => {
    expect([reloadLimit(0), reloadLimit(51), reloadLimit(150), reloadLimit(900)]).toEqual([50, 51, 150, 200]);
  });

  it("shows a row fetched for a link once, in its own place", () => {
    const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);
    expect(ids(appendPage([{ id: "a" }, { id: "b" }, { id: "old" }], [{ id: "c" }, { id: "old" }, { id: "z" }]))).toEqual(["a", "b", "c", "old", "z"]);
  });

  it("knows which row a link points at", () => {
    expect(linkedRow("?quote=q1")).toEqual({ kind: "quote", id: "q1" });
    expect(linkedRow("?invoice=i1")).toEqual({ kind: "invoice", id: "i1" });
    expect(linkedRow("?new=quote")).toBeNull();
    expect(linkedRow("")).toBeNull();
  });

  it("asks for a linked row only when the first page does not have it", async () => {
    const one = vi.fn(async (id: string) => ({ id }));
    expect(await withLinked([{ id: "a" }], "a", one)).toEqual([{ id: "a" }]);
    expect(await withLinked([{ id: "a" }], null, one)).toEqual([{ id: "a" }]);
    expect(one).not.toHaveBeenCalled();
    expect(await withLinked([{ id: "a" }], "old", one)).toEqual([{ id: "a" }, { id: "old" }]);
    expect(await withLinked([{ id: "a" }], "gone", async () => Promise.reject(new Error("not_found")))).toEqual([{ id: "a" }]);
  });
});

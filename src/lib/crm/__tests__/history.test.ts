import { describe, expect, it } from "vitest";
import { mergeHistory, totalsOf, type HistoryItem } from "../history";

const item = (kind: HistoryItem["kind"], id: string, at: string, extra: Partial<HistoryItem> = {}): HistoryItem => ({ kind, id, at, title: `${kind} ${id}`, detail: null, href: null, ...extra });

describe("customer history", () => {
  it("merges every source newest first, once per record", () => {
    const merged = mergeHistory([
      [item("quote", "q1", "2026-12-01T10:00:00Z"), item("quote", "q1", "2026-12-01T10:00:00Z")],
      [item("booking", "b1", "2026-12-10T09:00:00Z")],
      [item("enquiry", "e1", "2026-11-20T09:00:00Z"), item("note", "n1", "")],
    ]);
    expect(merged.map((m) => m.id)).toEqual(["b1", "q1", "e1"]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: 10 }, (_, i) => item("note", `n${i}`, `2026-12-0${i}T00:00:00Z`));
    expect(mergeHistory([many], 3)).toHaveLength(3);
  });

  it("totals what the customer has paid per currency and counts quotes, bookings and invoices", () => {
    const t = totalsOf([
      item("sale", "s1", "2026-12-01T00:00:00Z", { amount_minor: 2500, currency: "GBP", detail: "Paid at the till" }),
      item("invoice", "i1", "2026-12-02T00:00:00Z", { amount_minor: 10000, currency: "GBP", detail: "Paid in part or full (paid)" }),
      item("invoice", "i2", "2026-12-03T00:00:00Z", { amount_minor: 9900, currency: "GBP", detail: "sent" }),
      item("quote", "q1", "2026-12-04T00:00:00Z", { amount_minor: 5000, currency: "GBP", detail: "draft" }),
      item("booking", "b1", "2026-12-05T00:00:00Z"),
    ]);
    expect(t).toEqual({ paid: { GBP: 12500 }, quotes: 1, invoices: 2, bookings: 1 });
  });
});

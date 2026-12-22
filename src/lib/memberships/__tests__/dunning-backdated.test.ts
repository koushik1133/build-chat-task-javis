import { describe, expect, it, vi } from "vitest";

/** A member moved across with a back-dated start gets the same retry days as anyone else, counted from when they were added. */
const db = vi.hoisted(() => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/money/invoices", () => ({ voidInvoice: vi.fn(async () => undefined) }));
vi.mock("../notify", () => ({ contactEmail: vi.fn(async () => ({ name: "A", email: null })), notifyMember: vi.fn(async () => true), payUrlFor: vi.fn(async () => null) }));

import { recordFailure } from "../dunning";
import type { ChargeRow, SubRow } from "../store";

const DAY = 86_400_000;
const added = new Date("2026-06-26T09:00:00Z");
const sub = (created: Date) => ({ id: "s1", status: "active", failed_attempts: 1, created_at: created, contact_id: "c1" }) as unknown as SubRow;
const charge = (periodStart: Date) => ({ id: "ch1", period_start: periodStart, amount_minor: 5000, invoice_id: "i1" }) as unknown as ChargeRow;

describe("retry days of a back-dated member", () => {
  it("count from the day they were added, not from the start of a period that began weeks earlier", async () => {
    const now = new Date(added.getTime() + DAY);
    const out = await recordFailure({ dataId: "org", sub: sub(added), charge: charge(new Date("2026-06-01T00:00:00Z")), reason: "awaiting_payment", savedMethod: false, now, currency: "USD" });
    expect(out).toMatchObject({ outcome: "retry", at: new Date(added.getTime() + 3 * DAY) });
  });

  it("still count from the start of the period for an ordinary renewal", async () => {
    const start = new Date("2026-07-26T09:00:00Z");
    const out = await recordFailure({ dataId: "org", sub: sub(added), charge: charge(start), reason: "awaiting_payment", savedMethod: false, now: new Date(start.getTime() + DAY), currency: "USD" });
    expect(out).toMatchObject({ outcome: "retry", at: new Date(start.getTime() + 3 * DAY) });
  });
});

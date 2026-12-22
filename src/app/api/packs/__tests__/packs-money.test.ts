import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const st = vi.hoisted(() => ({ billing: true }));
vi.mock("@/lib/auth/scope", () => ({
  requireScope: vi.fn(async () => ({ dataId: "org", userId: "u1", can: (area: string) => (area === "billing" ? st.billing : true) })),
}));
const view = vi.hoisted(() => ({
  id: "p1", contact_id: "c1", contact_name: "Ann", contact_email: "ann@x.test", name: "10 sessions", total: 10, remaining: 10, invoice_id: "inv1",
  invoice_number: "INV-7", invoice_status: "sent", invoice_total_minor: 12000, invoice_paid_minor: 0, invoice_currency: "USD", hold_until_paid: true, usable: false,
}));
vi.mock("@/lib/scheduling/packs", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scheduling/packs")>("@/lib/scheduling/packs");
  return { ...actual, listPackViews: vi.fn(async () => [view]), getPackView: vi.fn(async () => view) };
});

import { GET as list } from "@/app/api/packs/route";
import { GET as one } from "@/app/api/packs/[id]/route";

beforeEach(() => {
  st.billing = true;
});

describe("what a pack shows to someone without billing access", () => {
  it("billing sees the price and the invoice number", async () => {
    const res = await list(new NextRequest("http://localhost/api/packs"));
    const { packs } = await res.json();
    expect(packs[0]).toMatchObject({ invoice_number: "INV-7", invoice_total_minor: 12000, invoice_currency: "USD" });
  });

  it("a calendar-only role sees whether it is paid, not what it cost", async () => {
    st.billing = false;
    const { packs } = await (await list(new NextRequest("http://localhost/api/packs"))).json();
    expect(packs[0]).toMatchObject({ invoice_status: "sent", usable: false, invoice_number: null, invoice_total_minor: null, invoice_paid_minor: null, invoice_currency: null });
    const { pack } = await (await one(new NextRequest("http://localhost/api/packs/p1"), { params: Promise.resolve({ id: "p1" }) })).json();
    expect(pack.invoice_total_minor).toBeNull();
    expect(pack.invoice_number).toBeNull();
  });
});

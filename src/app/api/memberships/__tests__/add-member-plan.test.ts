import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

/** A workspace whose plan no longer includes memberships cannot add members by hand either. */
const addMember = vi.hoisted(() => vi.fn());
const planGate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/scope", () => ({
  requireScope: vi.fn(async () => ({ dataId: "org", userId: "u1", can: () => true })),
  scopeErrorResponse: () => null,
}));
vi.mock("@/lib/plans/http", () => ({ planGate }));
vi.mock("@/lib/memberships/subscriptions", () => ({
  addMember,
  AddMemberSchema: { safeParse: (data: unknown) => ({ success: true, data }) },
  listSubscriptions: vi.fn(),
  getSubscription: vi.fn(),
}));

import { POST } from "../subscriptions/route";

const req = () => new NextRequest("http://localhost/api/memberships/subscriptions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ plan_id: "p1", contact_id: "c1", quantity: 1, payment: "cash" }) });

beforeEach(() => {
  addMember.mockReset();
  planGate.mockReset();
});

describe("POST /api/memberships/subscriptions", () => {
  it("is refused when the workspace's plan does not include memberships", async () => {
    planGate.mockResolvedValue(NextResponse.json({ error: "plan_limit" }, { status: 402 }));
    const res = await POST(req());
    expect(res.status).toBe(402);
    expect(addMember).not.toHaveBeenCalled();
    expect(planGate).toHaveBeenCalledWith(expect.objectContaining({ dataId: "org" }), { feature: "memberships" });
  });
});

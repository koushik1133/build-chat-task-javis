import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ homeVisitTypeIds: vi.fn(), createBooking: vi.fn() }));

vi.mock("@/lib/request-limits", () => ({
  clientIp: () => "203.0.113.9",
  rateLimitAsync: async () => ({ allowed: true }),
  readCappedText: async (req: Request) => req.text(),
}));
vi.mock("@/lib/calendar/booking", () => ({
  BookingConflictError: class extends Error {},
  BookingValidationError: class extends Error {},
  availableSlots: vi.fn(),
  createBooking: m.createBooking,
  recordBookingConsent: vi.fn(),
  getBookingTypeBySlug: async () => ({ id: "type1", active: true }),
  homeVisitTypeIds: m.homeVisitTypeIds,
  resolveOrgBySlug: async () => ({ dataId: "org1", slug: "acme" }),
}));

const post = async () => {
  const { POST } = await import("@/app/api/book/[org]/[type]/route");
  const req = new NextRequest("http://localhost/api/book/acme/clean", { method: "POST", body: JSON.stringify({ name: "Hal", email: "hal@example.test", startsAt: "2027-02-01T10:00:00.000Z" }) });
  return POST(req, { params: Promise.resolve({ org: "acme", type: "clean" }) });
};

describe("public home-visit booking", () => {
  it("never books without the address because the setting could not be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    m.homeVisitTypeIds.mockRejectedValueOnce(new Error("connection reset"));
    const res = await post();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/connection reset/);
    expect(m.createBooking).not.toHaveBeenCalled();
  });

  it("asks for the address on a home-visit type", async () => {
    m.homeVisitTypeIds.mockResolvedValueOnce(new Set(["type1"]));
    const res = await post();
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "address_required" });
  });
});

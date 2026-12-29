import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

/** The website widget books by the same rules as the booking page: visit address, deposit and card links. */
const cal = vi.hoisted(() => ({
  createBooking: vi.fn(),
  homeVisitTypeIds: vi.fn(async () => new Set<string>()),
  getBookingTypeBySlug: vi.fn(async () => ({ id: "bt1", slug: "visit", name: "Visit", duration_minutes: 60, active: true })),
  availableSlots: vi.fn(async () => ({ timezone: "UTC", slots: [] })),
  listBookingTypes: vi.fn(async () => []),
  recordBookingConsent: vi.fn(async () => undefined),
  BookingConflictError: class extends Error {},
  BookingValidationError: class extends Error {},
}));
vi.mock("@/lib/calendar/booking", () => cal);
vi.mock("@/lib/webchat/public-config", () => ({ loadSiteForWidget: vi.fn(async () => ({ id: "s", user_id: "org" })) }));
vi.mock("@/lib/webchat/http", async (actual) => ({ ...(await actual<typeof import("@/lib/webchat/http")>()), widgetCors: vi.fn(async () => ({})), enforceLimits: vi.fn(async () => null) }));
vi.mock("@/lib/calendar/booking-limits", () => ({ bookingEmailAllowed: vi.fn(async () => true) }));

import { GET, POST } from "../[siteId]/route";

const siteId = "7f0c1c9e-3d55-4a56-9a0e-1f2b3c4d5e6f";
const ctx = { params: Promise.resolve({ siteId }) };
const url = `http://localhost/api/widget/booking/${siteId}`;
const book = (extra: Record<string, unknown> = {}) =>
  POST(new NextRequest(url, { method: "POST", body: JSON.stringify({ type: "visit", name: "Ann", email: "ann@x.test", startsAt: "2027-01-10T18:00:00.000Z", ...extra }) }), ctx);

beforeEach(() => {
  cal.homeVisitTypeIds.mockReset().mockResolvedValue(new Set(["bt1"]));
  cal.createBooking.mockReset().mockResolvedValue({ booking: { id: "b1", starts_at: "s", ends_at: "e", status: "confirmed" }, cancelToken: "c", payment: { depositUrl: "https://pay.test/d", cardUrl: null } });
});

it("refuses a home visit without a usable address", async () => {
  const none = await book();
  expect([none.status, (await none.json()).error]).toEqual([400, "address_required"]);
  const half = await book({ address: { line1: "12 Elm Street" } });
  expect([half.status, (await half.json()).error]).toEqual([400, "address_invalid"]);
  expect(cal.createBooking).not.toHaveBeenCalled();
});

it("keeps the address of a home visit and returns the deposit link", async () => {
  const r = await book({ address: { line1: " 12 Elm Street ", city: "Springfield", postal_code: "" } });
  expect(r.status).toBe(201);
  expect(await r.json()).toMatchObject({ cancelPath: "/book/cancel/c", depositUrl: "https://pay.test/d", cardUrl: null });
  expect(cal.createBooking).toHaveBeenCalledWith("org", expect.objectContaining({ siteAddress: { line1: "12 Elm Street", city: "Springfield" } }));
});

it("never stores an address for other types", async () => {
  cal.homeVisitTypeIds.mockResolvedValue(new Set());
  expect((await book({ address: { line1: "12 Elm Street", city: "Springfield" } })).status).toBe(201);
  expect(cal.createBooking).toHaveBeenCalledWith("org", expect.objectContaining({ siteAddress: null }));
});

it("tells the form whether to ask for an address", async () => {
  const ask = async () => (await (await GET(new NextRequest(`${url}?type=visit`), ctx)).json()).type.homeVisit;
  expect(await ask()).toBe(true);
  cal.homeVisitTypeIds.mockResolvedValue(new Set());
  expect(await ask()).toBe(false);
});

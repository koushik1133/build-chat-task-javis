import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

/** Who may book a table online, and how often: refusals make no reservation and use up nobody else's share. */
const res = vi.hoisted(() => ({ book: vi.fn(), isRepeatBooking: vi.fn(async () => false) }));
vi.mock("@/lib/restaurant/reservations", () => res);
vi.mock("@/lib/restaurant/http", async () => {
  const { NextResponse } = await import("next/server");
  return {
    ok: (body: unknown, status = 200) => NextResponse.json(body, { status }),
    parseBody: async (req: Request, schema: { parse: (v: unknown) => unknown }) => ({ ok: true, data: schema.parse(await req.json()) }),
    publicOrgRoute: (_n: string, _l: number, fn: (req: NextRequest, org: { dataId: string; slug: string }) => Promise<Response>) => (req: NextRequest) => fn(req, { dataId: "org", slug: "org" }),
  };
});

import { resetRateLimits } from "@/lib/request-limits";
import { POST } from "../[org]/reservations/route";

const send = async (email: string, ip: string): Promise<number> => {
  const req = new NextRequest("http://localhost/api/dine/org/reservations", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
    body: JSON.stringify({ name: "G", email, party: 2, starts_at: "2027-01-10T18:00:00.000Z", client_uuid: crypto.randomUUID() }),
  });
  return (await POST(req, { params: Promise.resolve({ org: "org" }) })).status;
};

beforeEach(() => {
  resetRateLimits();
  res.isRepeatBooking.mockReset().mockResolvedValue(false);
  res.book.mockReset().mockImplementation(async (_d: string, i: { email: string }) => ({ duplicate: false, pay_url: null, manage_url: null, reservation: { status: "booked", starts_at: "", party: 2, email: i.email } }));
});

it("refuses the seventh booking for one email in an hour, from any address, and books nothing", async () => {
  for (let i = 0; i < 6; i++) expect(await send("v@x.test", `10.0.0.${i}`)).toBe(201);
  expect(await send("v@x.test", "10.0.0.99")).toBe(429);
  expect(res.book).toHaveBeenCalledTimes(6);
});

it("one caller cannot use up the restaurant's hour", async () => {
  const mine: number[] = [];
  for (let i = 0; i < 130; i++) mine.push(await send(`a${i}@x.test`, "10.1.1.1"));
  expect(mine.filter((s) => s === 201)).toHaveLength(20);
  expect(await send("guest@x.test", "10.2.2.2")).toBe(201);
});

it("a repeat after a lost answer meets no limit", async () => {
  for (let i = 0; i < 7; i++) await send("v@x.test", "10.0.0.1");
  res.isRepeatBooking.mockResolvedValue(true);
  res.book.mockResolvedValue({ duplicate: true, pay_url: null, manage_url: null, reservation: { status: "booked", starts_at: "", party: 2, email: "v@x.test" } });
  expect(await send("v@x.test", "10.0.0.1")).toBe(200);
});

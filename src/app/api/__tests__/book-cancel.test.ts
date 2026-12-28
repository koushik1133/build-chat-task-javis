import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const cancelBooking = vi.fn<(...a: unknown[]) => Promise<unknown>>();
const cancelSeat = vi.fn<(...a: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/request-limits", () => ({ clientIp: () => "1.2.3.4", rateLimitAsync: async () => ({ allowed: true }) }));
vi.mock("@/lib/calendar/booking", () => ({ cancelBookingByToken: (...a: unknown[]) => cancelBooking(...a) }));
vi.mock("@/lib/scheduling/classes", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scheduling/classes")>("@/lib/scheduling/classes").catch(() => null);
  class ClassError extends Error {
    constructor(public readonly code: string, message: string, public readonly status = 400) {
      super(message);
      this.name = "ClassError";
    }
  }
  return { ...(actual ?? {}), ClassError, cancelSeatByToken: (...a: unknown[]) => cancelSeat(...a) };
});

import { POST } from "@/app/api/book/cancel/[token]/route";
import { ClassError } from "@/lib/scheduling/classes";

const call = (token: string, kind = "class") =>
  POST(new NextRequest(`http://localhost/api/book/cancel/${token}?kind=${kind}`, { method: "POST" }), { params: Promise.resolve({ token }) });

beforeEach(() => {
  cancelBooking.mockReset();
  cancelSeat.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("POST /api/book/cancel/[token] for a class seat", () => {
  it("cancels a seat", async () => {
    cancelSeat.mockResolvedValue({ id: "s1", status: "cancelled" });
    const res = await call("tok");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, seat: { id: "s1", status: "cancelled" } });
  });

  it("answers 409 with the reason when the class has started, not a 500", async () => {
    cancelSeat.mockRejectedValue(new ClassError("class_started", "This class has already started.", 409));
    const res = await call("tok");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "class_started", detail: "This class has already started." });
  });

  it("answers 409 for a seat that is no longer booked", async () => {
    cancelSeat.mockRejectedValue(new ClassError("seat_closed", "This booking can no longer be cancelled online.", 409));
    const res = await call("tok");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("seat_closed");
  });

  it("still answers 404 for an unknown link and 500 for a real failure", async () => {
    cancelSeat.mockResolvedValueOnce(null);
    expect((await call("nope")).status).toBe(404);
    cancelSeat.mockRejectedValueOnce(new Error("db down"));
    expect((await call("tok")).status).toBe(500);
  });
});

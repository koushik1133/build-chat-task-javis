import { z } from "zod";
import { bookingEmailAllowed } from "@/lib/calendar/booking-limits";
import { book, isRepeatBooking } from "@/lib/restaurant/reservations";
import { ok, parseBody, publicOrgRoute } from "@/lib/restaurant/http";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { Timestamp } from "@/lib/validation/timestamp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(200),
    phone: z.string().trim().max(40).regex(/^[+\d\s().-]*$/).optional(),
    party: z.number().int().min(1).max(50),
    starts_at: Timestamp,
    note: z.string().trim().max(400).optional(),
    client_uuid: z.guid(),
  })
  .strict();

const HOUR = 3_600_000;
/** Bookings an hour: from one address, and for the whole restaurant. */
const PER_CALLER = 20;
const PER_RESTAURANT = 120;

/** POST — book a table (idempotent on client_uuid). Tables, deposit and times are decided here, never by the request. */
export const POST = publicOrgRoute<{ org: string }>("book", 10, async (req, org) => {
  const body = await parseBody(req, Body, 8_000);
  if (!body.ok) return body.res;
  // A repeat after a lost answer gets its booking back: it makes nothing new and sends no email.
  if (!(await isRepeatBooking(org.dataId, body.data.client_uuid))) {
    // The caller's own limits first: what they are refused must not use up the restaurant's shared hour.
    const allowed =
      (await rateLimitAsync(`dine:book:hour:${org.dataId}:${clientIp(req)}`, PER_CALLER, HOUR)).allowed &&
      (await bookingEmailAllowed(org.dataId, body.data.email)) &&
      // A shared ceiling per workspace: many addresses cannot fill a whole service in minutes.
      (await rateLimitAsync(`dine:book:org:${org.dataId}`, PER_RESTAURANT, HOUR)).allowed;
    if (!allowed) return ok({ error: "rate_limited" }, 429);
  }
  const r = await book(org.dataId, body.data, { source: "online" });
  // A replay of someone else's uuid learns nothing beyond that it worked.
  if (r.duplicate && r.reservation.email !== body.data.email.toLowerCase()) return ok({ error: "duplicate" }, 409);
  return ok({ status: r.reservation.status, starts_at: r.reservation.starts_at, party: r.reservation.party, pay_url: r.pay_url, manage_url: r.manage_url, duplicate: r.duplicate }, r.duplicate ? 200 : 201);
});

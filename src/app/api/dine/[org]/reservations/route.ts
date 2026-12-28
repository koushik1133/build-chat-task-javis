import { z } from "zod";
import { book } from "@/lib/restaurant/reservations";
import { ok, parseBody, publicOrgRoute } from "@/lib/restaurant/http";
import { rateLimitAsync } from "@/lib/request-limits";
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

/** POST — book a table (idempotent on client_uuid). Tables, deposit and times are decided here, never by the request. */
export const POST = publicOrgRoute<{ org: string }>("book", 10, async (req, org) => {
  const body = await parseBody(req, Body, 8_000);
  if (!body.ok) return body.res;
  // A shared ceiling per workspace: many addresses cannot fill a whole service in minutes.
  if (!(await rateLimitAsync(`dine:book:org:${org.dataId}`, 120, 3_600_000)).allowed) return ok({ error: "rate_limited" }, 429);
  const r = await book(org.dataId, body.data, { source: "online" });
  // A replay of someone else's uuid learns nothing beyond that it worked.
  if (r.duplicate && r.reservation.email !== body.data.email.toLowerCase()) return ok({ error: "duplicate" }, 409);
  return ok({ status: r.reservation.status, starts_at: r.reservation.starts_at, party: r.reservation.party, pay_url: r.pay_url, manage_url: r.manage_url, duplicate: r.duplicate }, r.duplicate ? 200 : 201);
});

import { z } from "zod";
import { auditReservation, book, listReservations } from "@/lib/restaurant/reservations";
import { getContext } from "@/lib/restaurant/db";
import { serviceDay } from "@/lib/restaurant/floor";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";
import { Timestamp } from "@/lib/validation/timestamp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?date=YYYY-MM-DD — the book for one service day. */
export const GET = staffRoute("reservations", "view", async (req, scope) => {
  const date = req.nextUrl.searchParams.get("date");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return ok({ error: "invalid_query" }, 400);
  const { timezone } = await getContext(scope.dataId);
  const day = serviceDay(new Date(), timezone, date ?? undefined);
  return ok({ reservations: await listReservations(scope.dataId, { from: day.from, to: day.to, limit: 500 }), timezone });
});

const Body = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(200).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    party: z.number().int().min(1).max(200),
    starts_at: Timestamp,
    note: z.string().trim().max(600).nullable().optional(),
    staff_note: z.string().trim().max(600).nullable().optional(),
    client_uuid: z.guid(),
    table_ids: z.array(z.string().min(1).max(100)).max(8).optional(),
    contact_id: z.string().max(100).nullable().optional(),
    force: z.boolean().optional(),
  })
  .strict();

export const POST = staffRoute("reservations.create", "floor", async (req, scope) => {
  const body = await parseBody(req, Body, 16_000);
  if (!body.ok) return body.res;
  const r = await book(scope.dataId, body.data, { source: "staff", actorId: scope.userId });
  if (!r.duplicate) await auditReservation(scope, "created", r.reservation);
  return ok({ reservation: r.reservation, duplicate: r.duplicate }, r.duplicate ? 200 : 201);
});

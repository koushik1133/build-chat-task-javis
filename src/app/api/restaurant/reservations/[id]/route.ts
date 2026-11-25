import { z } from "zod";
import { auditReservation, cancelReservation, changeReservation, confirmReservation, getReservation, markNoShow, MoveSchema } from "@/lib/restaurant/reservations";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = staffRoute<P>("reservation", "view", async (_req, scope, { id }) => {
  const reservation = await getReservation(scope.dataId, id);
  return reservation ? ok({ reservation }) : ok({ error: "not_found" }, 404);
});

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("confirm") }).strict(),
  z.object({ action: z.literal("no_show") }).strict(),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(300).optional(), refund: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("change"), change: MoveSchema }).strict(),
]);

export const PATCH = staffRoute<P>("reservation.update", "floor", async (req, scope, { id }) => {
  const body = await parseBody(req, Body, 16_000);
  if (!body.ok) return body.res;
  const b = body.data;
  if (b.action === "cancel") {
    const r = await cancelReservation(scope.dataId, id, { by: "staff", reason: b.reason ?? null, refund: b.refund });
    await auditReservation(scope, "cancelled", r.reservation);
    return ok(r);
  }
  const reservation = b.action === "confirm" ? await confirmReservation(scope.dataId, id) : b.action === "no_show" ? await markNoShow(scope.dataId, id) : await changeReservation(scope.dataId, id, b.change);
  await auditReservation(scope, b.action, reservation);
  return ok({ reservation });
});

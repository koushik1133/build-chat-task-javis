import { z } from "zod";
import { cancelReservation, confirmReservation, resolveManageToken } from "@/lib/restaurant/reservations";
import { getContext } from "@/lib/restaurant/db";
import { publicReservation } from "@/lib/restaurant/public";
import { ok, parseBody, publicOrgRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { org: string; token: string };
const Body = z.object({ action: z.enum(["confirm", "cancel"]) }).strict();

/** GET — the guest's own reservation. Changing it needs a POST, so a mail scanner opening the link changes nothing. */
export const GET = publicOrgRoute<P>("manage", 60, async (_req, org, { token }) => {
  const r = await resolveManageToken(org.dataId, token);
  return r ? ok({ reservation: publicReservation(r, await getContext(org.dataId)) }) : ok({ error: "not_found" }, 404);
});

export const POST = publicOrgRoute<P>("manage_change", 20, async (req, org, { token }) => {
  const body = await parseBody(req, Body, 1_000);
  if (!body.ok) return body.res;
  const r = await resolveManageToken(org.dataId, token);
  if (!r) return ok({ error: "not_found" }, 404);
  const ctx = await getContext(org.dataId);
  if (body.data.action === "confirm") return ok({ reservation: publicReservation(await confirmReservation(org.dataId, r.id), ctx) });
  const out = await cancelReservation(org.dataId, r.id, { by: "guest" });
  return ok({ reservation: publicReservation(out.reservation, ctx), refunded: out.refunded });
});

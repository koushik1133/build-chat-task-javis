import { z } from "zod";
import { acceptGuestOrder, rejectGuestOrder } from "@/lib/restaurant/guest";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["accept", "reject"]) }).strict();

export const POST = staffRoute<{ id: string }>("guest_orders", "floor", async (req, scope, { id }) => {
  const body = await parseBody(req, Body, 2_000);
  if (!body.ok) return body.res;
  if (body.data.action === "accept") return ok(await acceptGuestOrder(scope.dataId, id, scope.userId));
  await rejectGuestOrder(scope.dataId, id, scope.userId);
  return ok({ id, status: "rejected" });
});

import { z } from "zod";
import { leaveWaiting, notifyReady } from "@/lib/restaurant/waitlist";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["ready", "left"]) }).strict();

export const PATCH = staffRoute<{ id: string }>("waitlist.update", "floor", async (req, scope, { id }) => {
  const body = await parseBody(req, Body, 2_000);
  if (!body.ok) return body.res;
  if (body.data.action === "ready") return ok(await notifyReady(scope.dataId, id));
  await leaveWaiting(scope.dataId, id);
  return ok({ id, status: "left" });
});

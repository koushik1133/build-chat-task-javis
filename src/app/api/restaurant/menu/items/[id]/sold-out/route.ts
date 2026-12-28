import { z } from "zod";
import { setSoldOut } from "@/lib/restaurant/menu";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ sold_out: z.boolean() }).strict();

/** POST — the sold out switch, for anyone working the floor. */
export const POST = staffRoute<{ id: string }>("menu.sold_out", "floor", async (req, scope, { id }) => {
  const body = await parseBody(req, Body, 2_000);
  if (!body.ok) return body.res;
  await setSoldOut(scope.dataId, id, body.data.sold_out);
  return ok({ id, sold_out: body.data.sold_out });
});

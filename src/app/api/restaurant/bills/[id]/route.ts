import { z } from "zod";
import { BillQuoteSchema, payBill, PayBillSchema, quoteBill } from "@/lib/restaurant/bills";
import { actorOf, ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [z.object({ action: z.literal("quote"), bill: BillQuoteSchema }).strict(), z.object({ action: z.literal("pay"), bill: PayBillSchema }).strict()]);

/** POST — `quote` prices a bill (tax, tip, deposit); `pay` closes it through one POS sale (repeating it returns that sale). */
export const POST = staffRoute<{ id: string }>("bills", "floor", async (req, scope, { id }) => {
  const body = await parseBody(req, Body, 32_000);
  if (!body.ok) return body.res;
  if (body.data.action === "quote") return ok(await quoteBill(scope.dataId, id, body.data.bill));
  return ok(await payBill(scope.dataId, actorOf(scope, req), id, body.data.bill));
});

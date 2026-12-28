import { addWaiting, listWaitlist, suggestWait, WaitlistSchema } from "@/lib/restaurant/waitlist";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — who is waiting; with ?party=N also the suggested wait. */
export const GET = staffRoute("waitlist", "view", async (req, scope) => {
  const party = Number(req.nextUrl.searchParams.get("party"));
  const quote = Number.isInteger(party) && party > 0 && party <= 100 ? await suggestWait(scope.dataId, party) : null;
  return ok({ waitlist: await listWaitlist(scope.dataId), quote_min: quote });
});

export const POST = staffRoute("waitlist.add", "floor", async (req, scope) => {
  const body = await parseBody(req, WaitlistSchema, 8_000);
  if (!body.ok) return body.res;
  return ok({ entry: await addWaiting(scope.dataId, body.data, scope.userId) }, 201);
});

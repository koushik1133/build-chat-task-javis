import { availability } from "@/lib/restaurant/reservations";
import { ok, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?date=YYYY-MM-DD&party=2 — times for a staff booking. */
export const GET = staffRoute("availability", "view", async (req, scope) => {
  const date = req.nextUrl.searchParams.get("date") ?? "";
  const party = Number(req.nextUrl.searchParams.get("party"));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(party) || party < 1 || party > 200) return ok({ error: "invalid_query" }, 400);
  return ok({ slots: await availability(scope.dataId, date, party, { online: false }) });
});

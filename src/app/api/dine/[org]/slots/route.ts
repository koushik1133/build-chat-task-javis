import { availability } from "@/lib/restaurant/reservations";
import { getContext } from "@/lib/restaurant/db";
import { ok, publicOrgRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?date=YYYY-MM-DD&party=2 — bookable times (free ones only). */
export const GET = publicOrgRoute<{ org: string }>("slots", 60, async (req, org) => {
  const date = req.nextUrl.searchParams.get("date") ?? "";
  const party = Number(req.nextUrl.searchParams.get("party"));
  const ctx = await getContext(org.dataId);
  if (!ctx.settings.online) return ok({ error: "not_found" }, 404);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(party) || party < ctx.settings.min_party || party > ctx.settings.max_party) return ok({ error: "invalid_query" }, 400);
  const slots = await availability(org.dataId, date, party, { online: true, context: ctx });
  return ok({ slots: slots.filter((s) => s.available).map((s) => s.starts_at), timezone: ctx.timezone });
});

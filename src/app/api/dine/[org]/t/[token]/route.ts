import { getContext } from "@/lib/restaurant/db";
import { GuestOrderSchema, guestOrderStatus, placeGuestOrder, resolveTableToken } from "@/lib/restaurant/guest";
import { loadMenu, publicMenu } from "@/lib/restaurant/menu";
import { ok, parseBody, publicOrgRoute } from "@/lib/restaurant/http";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { org: string; token: string };

/** GET — the menu for this table; ?orders=<uuid,…> adds the state of this phone's own orders. */
export const GET = publicOrgRoute<P>("table", 120, async (req, org, { token }) => {
  const table = await resolveTableToken(org.dataId, token);
  if (!table) return ok({ error: "not_found" }, 404);
  const uuids = (req.nextUrl.searchParams.get("orders") ?? "").split(",").filter((u) => /^[0-9a-f-]{36}$/i.test(u)).slice(0, 20);
  const ctx = await getContext(org.dataId);
  const orders = await guestOrderStatus(table, uuids);
  if (!ctx.settings.qr_ordering) return ok({ table: table.name, open: false, menus: [], currency: ctx.currency, orders });
  return ok({ table: table.name, open: true, ...publicMenu(await loadMenu(org.dataId, new Date(), ctx)), orders });
});

/** POST — place an order: item and option ids only, the price comes from the menu here. */
export const POST = publicOrgRoute<P>("order", 20, async (req, org, { token }) => {
  const table = await resolveTableToken(org.dataId, token);
  if (!table) return ok({ error: "not_found" }, 404);
  if (!(await rateLimitAsync(`dine:order:table:${table.tableId}`, 40, 600_000)).allowed) return ok({ error: "rate_limited" }, 429);
  const body = await parseBody(req, GuestOrderSchema, 16_000);
  if (!body.ok) return body.res;
  const r = await placeGuestOrder(table, body.data);
  return ok(r, r.duplicate ? 200 : 201);
});

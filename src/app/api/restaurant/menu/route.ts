import { loadMenu } from "@/lib/restaurant/menu";
import { ok, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — the whole menu with today's prices, options and sold out state. */
export const GET = staffRoute("menu", "view", async (_req, scope) => {
  const m = await loadMenu(scope.dataId);
  return ok({ menus: m.menus, groups: [...m.groups.values()], happy_hours: m.hours, currency: m.ctx.currency });
});

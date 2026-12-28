import { foodCost, itemSales, serviceReport, voids } from "@/lib/restaurant/reports";
import { ok, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/restaurant/reports/{service|items|voids|food-cost}?from=&to= (ISO, at most 400 days) */
export const GET = staffRoute<{ kind: string }>("reports", "view", async (req, scope, { kind }) => {
  const sp = req.nextUrl.searchParams;
  const to = sp.get("to") ? new Date(String(sp.get("to"))) : new Date();
  const from = sp.get("from") ? new Date(String(sp.get("from"))) : new Date(to.getTime() - 7 * 86_400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to || to.getTime() - from.getTime() > 400 * 86_400_000) return ok({ error: "invalid_query", detail: "Use ISO dates, from before to, at most 400 days apart" }, 400);
  const p = { from, to };
  if (kind === "service") return ok({ report: await serviceReport(scope.dataId, p) });
  if (kind === "items") return ok({ report: await itemSales(scope.dataId, p) });
  if (kind === "voids") return ok({ report: await voids(scope.dataId, p) });
  if (kind === "food-cost") return ok({ report: await foodCost(scope.dataId, p) });
  return ok({ error: "not_found" }, 404);
});

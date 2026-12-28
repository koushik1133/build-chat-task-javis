import { listTabs, openTab, OpenTabSchema } from "@/lib/restaurant/tabs";
import { TAB_KINDS, TAB_STATUSES, type TabKind, type TabStatus } from "@/lib/restaurant/pure";
import { decodeCursor, page } from "@/lib/public-api/pagination";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?status=&kind=&limit=&cursor= */
export const GET = staffRoute("tabs", "view", async (req, scope) => {
  const sp = req.nextUrl.searchParams;
  const status = sp.get("status");
  const kind = sp.get("kind");
  const limit = Math.min(Math.max(Number(sp.get("limit")) || 50, 1), 200);
  const rows = await listTabs(scope.dataId, { status: (TAB_STATUSES as readonly string[]).includes(status ?? "") ? (status as TabStatus) : null, kind: (TAB_KINDS as readonly string[]).includes(kind ?? "") ? (kind as TabKind) : null, limit: limit + 1, cursor: decodeCursor(sp.get("cursor")) });
  const p = page(rows, limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return ok({ tabs: p.data, next_cursor: p.next_cursor });
});

/** POST — open a table tab, a takeaway or a delivery order (idempotent on client_uuid). */
export const POST = staffRoute("tabs.open", "floor", async (req, scope) => {
  const body = await parseBody(req, OpenTabSchema, 16_000);
  if (!body.ok) return body.res;
  return ok({ tab: await openTab(scope.dataId, scope.userId, body.data) }, 201);
});

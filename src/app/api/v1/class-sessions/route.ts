import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { listSessions } from "@/lib/scheduling/classes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sessions are a time-ordered window (from/to), not a cursor feed; `limit` caps the window. */
export const GET = op(ROUTES.listClassSessions, async ({ principal, query, list }) => {
  const from = query.from ? new Date(query.from) : new Date(Date.now() - 86_400_000);
  const to = query.to ? new Date(query.to) : new Date(from.getTime() + 30 * 86_400_000);
  const rows = await listSessions(principal.dataId, { from, to, bookingTypeId: query.booking_type_id ?? null, status: query.status ?? null, limit: list.limit });
  return { data: rows.map((r) => ({ ...r, starts_at: new Date(r.starts_at).toISOString(), ends_at: new Date(r.ends_at).toISOString() })), meta: { next_cursor: null } };
});

import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { listSessions, getSession } from "@/lib/scheduling/classes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getClassSession, async ({ principal, params }) => {
  const s = mustFind(await getSession(principal.dataId, params.id), "Class session");
  const start = new Date(s.starts_at);
  const view = (await listSessions(principal.dataId, { from: start, to: new Date(start.getTime() + 1), bookingTypeId: s.booking_type_id, limit: 50 })).find((v) => v.id === s.id);
  return { data: { ...(view ?? { ...s, type_name: "", staff_name: null, resource_name: null }), starts_at: start.toISOString(), ends_at: new Date(s.ends_at).toISOString() } };
});

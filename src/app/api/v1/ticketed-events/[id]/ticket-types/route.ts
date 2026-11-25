import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getEvent, listTicketTypes, publicType } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listEventTicketTypes, async ({ principal, params }) => {
  mustFind(await getEvent(principal.dataId, params.id), "Event");
  const types = await listTicketTypes(principal.dataId, params.id);
  return { data: types.map(publicType), meta: { next_cursor: null } };
});

import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getEvent } from "@/lib/ticketing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getTicketedEvent, async ({ principal, params }) => ({ data: mustFind(await getEvent(principal.dataId, params.id), "Event") }));

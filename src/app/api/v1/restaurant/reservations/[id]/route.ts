import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getReservation } from "@/lib/restaurant/reservations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getRestaurantReservation, async ({ principal, params }) => ({ data: mustFind(await getReservation(principal.dataId, params.id), "Reservation") }));

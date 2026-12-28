import { getFix } from "@/lib/timeclock/fixes";
import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getAttendanceFix, async ({ principal, params }) => ({ data: mustFind(await getFix(principal.dataId, params.id), "Request") }));

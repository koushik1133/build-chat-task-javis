import { getAttendance } from "@/lib/workforce/attendance";
import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getAttendance, async ({ principal, params }) => ({ data: mustFind(await getAttendance(principal.dataId, params.id), "Attendance") }));

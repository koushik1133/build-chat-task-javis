import { listAttendance } from "@/lib/workforce/attendance";
import { ROUTES } from "@/lib/public-api/registry";
import { op, singlePage } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listAttendance, async ({ principal, query, list }) =>
  singlePage(await listAttendance(principal.dataId, { from: query.from ?? null, to: query.to ?? null, staffId: query.staff_id ?? null, limit: list.limit }))
);

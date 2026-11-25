import { listFixes } from "@/lib/timeclock/fixes";
import { ROUTES } from "@/lib/public-api/registry";
import { op, singlePage } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listAttendanceFixes, async ({ principal, query, list }) => singlePage(await listFixes(principal.dataId, { status: query.status ?? null, staffId: query.staff_id ?? null, limit: list.limit })));

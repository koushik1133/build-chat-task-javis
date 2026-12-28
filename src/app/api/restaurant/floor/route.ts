import { floorView } from "@/lib/restaurant/floor";
import { ok, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = staffRoute("floor", "view", async (_req, scope) => ok(await floorView(scope.dataId)));

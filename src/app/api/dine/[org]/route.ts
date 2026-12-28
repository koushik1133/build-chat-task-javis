import { getContext } from "@/lib/restaurant/db";
import { ok, publicOrgRoute } from "@/lib/restaurant/http";
import { publicInfo } from "@/lib/restaurant/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — what the booking page needs. */
export const GET = publicOrgRoute<{ org: string }>("info", 60, async (_req, org) => ok(publicInfo(await getContext(org.dataId))));

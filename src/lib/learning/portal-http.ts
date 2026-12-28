import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { resolveShareToken } from "@/lib/share-tokens";
import type { Learner } from "./learner";

/** Portal token → learner (the contact the token belongs to), with the shared portal rate limit. */
export async function portalLearner(req: NextRequest, token: string, bucket = "portal", limit = 60): Promise<{ ok: true; learner: Learner & { contactId: string } } | { ok: false; res: NextResponse }> {
  if (!(await rateLimitAsync(`${bucket}:${clientIp(req)}`, limit, 60_000)).allowed) return { ok: false, res: NextResponse.json({ error: "rate_limited" }, { status: 429 }) };
  const t = await resolveShareToken("portal", token);
  if (!t) return { ok: false, res: NextResponse.json({ error: "not_found" }, { status: 404 }) };
  return { ok: true, learner: { dataId: t.user_id, contactId: t.entity_id } };
}

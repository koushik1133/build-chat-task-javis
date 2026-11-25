import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { RecruitingError } from "@/lib/recruiting/errors";
import { getOffer, sendOffer, syncOffer, voidOffer } from "@/lib/recruiting/offers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ActionSchema = z.object({ action: z.enum(["send", "void", "sync"]), message: z.string().trim().max(2000).nullable().optional() }).strict();

/** POST /api/recruiting/offers/[id] — { action: send | void | sync }. "sync" pulls the e-sign outcome (signed → accepted → hire). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, ActionSchema);
  if (!body.ok) return body.res;
  try {
    const id = await paramId(ctx);
    const d = s.scope.dataId;
    const offer =
      body.data.action === "send"
        ? await sendOffer(d, id, { message: body.data.message ?? null }, s.scope.userId)
        : body.data.action === "void"
          ? await voidOffer(d, id, s.scope.userId)
          : await syncOffer(d, id, { actorId: s.scope.userId, orgId: s.scope.orgId });
    if (!offer) throw new RecruitingError(404, "Offer not found");
    return NextResponse.json({ offer: (await getOffer(d, id)) ?? offer });
  } catch (err) {
    return hrError(err, "recruiting.offer.POST");
  }
}

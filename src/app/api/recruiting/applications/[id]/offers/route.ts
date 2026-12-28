import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { createOffer, OfferCreateSchema } from "@/lib/recruiting/offers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/recruiting/applications/[id]/offers — draft an offer letter (document + e-sign signers). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await hrScope({ edit: true, bucket: "recruiting" });
  if (!s.ok) return s.res;
  const body = await readJson(req, OfferCreateSchema, 128_000);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ offer: await createOffer(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId) }, { status: 201 });
  } catch (err) {
    return hrError(err, "recruiting.offers.POST");
  }
}

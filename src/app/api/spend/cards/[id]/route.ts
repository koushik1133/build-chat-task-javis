import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/money/http";
import { ignoreTxn, matchTxn, suggestionsFor, unmatchTxn } from "@/lib/spend/cards";
import { idParam, spendContext, spendError } from "@/lib/spend/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/spend/cards/[id] — candidate claim items for manual matching. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { finance: true });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ suggestions: await suggestionsFor(s.ctx.scope.dataId, await idParam(ctx)) });
  } catch (err) {
    return spendError(err, "spend.card.GET");
  }
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("match"), item_id: z.string().trim().min(1).max(100) }).strict(),
  z.object({ action: z.literal("unmatch") }).strict(),
  z.object({ action: z.literal("ignore") }).strict(),
]);

/** POST /api/spend/cards/[id] — {action: match(item_id)|unmatch|ignore}. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req, { finance: true, write: true });
  if (!s.ok) return s.res;
  const body = await parseBody(req, Body, 4_096);
  if (!body.ok) return body.res;
  try {
    const id = await idParam(ctx);
    const dataId = s.ctx.scope.dataId;
    const transaction = body.data.action === "match" ? await matchTxn(dataId, id, body.data.item_id) : body.data.action === "unmatch" ? await unmatchTxn(dataId, id) : await ignoreTxn(dataId, id);
    return NextResponse.json({ transaction });
  } catch (err) {
    return spendError(err, "spend.card.POST");
  }
}

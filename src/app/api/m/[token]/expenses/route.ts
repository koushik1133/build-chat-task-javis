import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { resolveCrewToken } from "@/lib/crew";
import { parseBody } from "@/lib/money/http";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { crewAddItem, crewDeleteItem, crewSpend, crewSubmit, crewUploadReceipt } from "@/lib/spend/crew";
import { spendError } from "@/lib/spend/http";
import { ItemInputSchema } from "@/lib/spend/types";
import { readReceiptForm } from "@/lib/spend/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ token: string }> };
const NO_STORE = { "Cache-Control": "no-store" };

async function gate(req: NextRequest, ctx: Ctx, bucket: string, limit: number) {
  if (!(await rateLimitAsync(`crew:spend:${bucket}:${clientIp(req)}`, limit, 60_000)).allowed) return { res: NextResponse.json({ error: "rate_limited" }, { status: 429 }) } as const;
  const { token } = await ctx.params;
  const t = await resolveCrewToken(token).catch(() => null);
  if (!t) return { res: NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE }) } as const;
  return { t } as const;
}

/** GET /api/m/[token]/expenses — the crew member's open draft, recent claims and the policy's categories. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const g = await gate(req, ctx, "r", 120);
  if ("res" in g) return g.res;
  try {
    return NextResponse.json(await crewSpend(g.t), { headers: NO_STORE });
  } catch (err) {
    return spendError(err, "crew.expenses.GET");
  }
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add_item"), item: ItemInputSchema }).strict(),
  z.object({ action: z.literal("delete_item"), claim_id: z.string().min(1).max(100), item_id: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal("submit"), claim_id: z.string().min(1).max(100) }).strict(),
]);

/**
 * POST /api/m/[token]/expenses
 *   multipart (file)            → store the receipt on the open draft, return suggestions (nothing saved as an item yet)
 *   JSON {action: add_item}     → confirmed line on the open draft
 *   JSON {action: delete_item | submit}
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const multipart = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
  const g = await gate(req, ctx, multipart ? "upload" : "w", multipart ? 20 : 60);
  if ("res" in g) return g.res;
  const t = g.t;
  try {
    if (multipart) {
      if (!(await rateLimitAsync(`crew:spend:receipts:${t.id}`, 60, 86_400_000)).allowed) return NextResponse.json({ error: "rate_limited", detail: "Too many receipts from this link today." }, { status: 429 });
      const form = await readReceiptForm(req);
      if (!form.ok) return form.res;
      return NextResponse.json(await crewUploadReceipt(t, form.file), { status: 201, headers: NO_STORE });
    }
    const parsed = await parseBody(req, Action, 16_384);
    if (!parsed.ok) return parsed.res;
    const a = parsed.data;
    if (a.action === "add_item") return NextResponse.json({ claim: await crewAddItem(t, a.item) }, { status: 201, headers: NO_STORE });
    if (a.action === "delete_item") return NextResponse.json({ claim: await crewDeleteItem(t, a.claim_id, a.item_id) }, { headers: NO_STORE });
    return NextResponse.json({ claim: await crewSubmit(t, a.claim_id) }, { headers: NO_STORE });
  } catch (err) {
    return spendError(err, "crew.expenses.POST");
  }
}

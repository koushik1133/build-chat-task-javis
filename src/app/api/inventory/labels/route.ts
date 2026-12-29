import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireScope } from "@/lib/auth/scope";
import { financeErrorResponse } from "@/lib/finance/http";
import { LabelError, labelsFor } from "@/lib/inventory/labels";
import { LABEL_LAYOUTS, LABEL_MAX } from "@/lib/inventory/labels.shared";
import { parseBody } from "@/lib/money/http";
import { pdfResponse } from "@/lib/pdf/documents";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z
  .object({
    layout: z.enum(LABEL_LAYOUTS),
    show: z.object({ name: z.boolean(), price: z.boolean(), sku: z.boolean() }).strict(),
    items: z.array(z.object({ id: z.string().min(1).max(100), qty: z.number().int().min(1).max(100_000) }).strict()).min(1).max(LABEL_MAX),
  })
  .strict();

/** POST /api/inventory/labels { layout, show, items: [{ id, qty }] } — a PDF of labels. Changes nothing, so people who can only view may print. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const rl = await rateLimitAsync(`product-labels:${scope.dataId}`, 30, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited", detail: "Too many requests. Wait a minute and try again." }, { status: 429 });
    const body = await parseBody(req, Body, 64_000);
    if (!body.ok) return body.res;
    return pdfResponse(await labelsFor(scope.dataId, body.data.items, body.data.layout, body.data.show), "inline");
  } catch (err) {
    if (err instanceof LabelError) return NextResponse.json({ error: "labels", detail: err.message }, { status: err.status });
    return financeErrorResponse(err, "inventory.labels.POST");
  }
}

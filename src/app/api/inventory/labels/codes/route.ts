import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { financeErrorResponse } from "@/lib/finance/http";
import { createProductCode, LabelError } from "@/lib/inventory/labels";
import { parseBody } from "@/lib/money/http";
import { rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ product_id: z.string().min(1).max(100) }).strict();

/** POST /api/inventory/labels/codes { product_id } — give a product without a barcode or SKU a code of its own. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const rl = await rateLimitAsync(`product-codes:${scope.dataId}`, 240, 60_000);
    if (!rl.allowed) return NextResponse.json({ error: "rate_limited", detail: "Too many requests. Wait a minute and try again." }, { status: 429 });
    const body = await parseBody(req, Body, 2_000);
    if (!body.ok) return body.res;
    const barcode = await createProductCode(scope.dataId, body.data.product_id);
    void recordAudit(scope, { action: "product.code_created", entity: "product", entityId: body.data.product_id, after: { barcode }, req });
    return NextResponse.json({ barcode });
  } catch (err) {
    if (err instanceof LabelError) return NextResponse.json({ error: "labels", detail: err.message }, { status: err.status });
    return financeErrorResponse(err, "inventory.labels.codes.POST");
  }
}

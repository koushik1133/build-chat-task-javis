import { NextResponse, type NextRequest } from "next/server";
import { viewableClaim } from "@/lib/spend/access";
import { idParam, spendContext, spendError } from "@/lib/spend/http";
import { openReceipt } from "@/lib/spend/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; attachmentId: string }> };

/** GET /api/spend/claims/[id]/receipts/[attachmentId] — the receipt (redirect to a 10-minute signed URL, or the bytes locally). */
export async function GET(req: NextRequest, ctx: Ctx) {
  const s = await spendContext(req);
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    await viewableClaim(s.ctx.scope.dataId, id, s.ctx.viewer);
    const opened = await openReceipt(s.ctx.scope.dataId, id, await idParam(ctx, "attachmentId"));
    if (!opened) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (opened.url) return NextResponse.redirect(opened.url, 302);
    const bytes = opened.bytes ?? Buffer.alloc(0);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": opened.attachment.content_type,
        "Content-Length": String(bytes.length),
        "Content-Disposition": `inline; filename="${opened.attachment.file_name.replace(/["\\\r\n]/g, "_")}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return spendError(err, "spend.receipt.GET");
  }
}

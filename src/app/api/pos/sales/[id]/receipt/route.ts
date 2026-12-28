import { NextResponse, type NextRequest } from "next/server";
import { pdfResponse } from "@/lib/pdf/documents";
import { paramId, posError, posScope } from "@/lib/pos/http";
import { issueReceiptLink, receiptForSale } from "@/lib/pos/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — 80 mm receipt PDF (?download=1 for an attachment, ?link=1 for a public share link instead). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const scope = await posScope(false);
    const id = await paramId(ctx);
    if (req.nextUrl.searchParams.get("link") === "1") {
      await receiptForSale(scope.dataId, id);
      return NextResponse.json(await issueReceiptLink(scope.dataId, id));
    }
    const built = await receiptForSale(scope.dataId, id);
    return pdfResponse(built, req.nextUrl.searchParams.get("download") ? "attachment" : "inline");
  } catch (err) {
    return posError(err, "pos.sales.id.receipt.GET");
  }
}

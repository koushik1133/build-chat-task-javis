import { NextResponse, type NextRequest } from "next/server";
import { editableClaim } from "@/lib/spend/access";
import { spendContext, spendError } from "@/lib/spend/http";
import { assertReceiptMeta, storeReceipt, suggestFromReceipt } from "@/lib/spend/receipts";
import { openDraftFor } from "@/lib/spend/store";
import { readReceiptForm } from "@/lib/spend/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/spend/receipts — quick capture. multipart: file, claim_id?
 * Stores the receipt on the given draft (or the caller's open draft, created
 * when missing) and returns OCR-lite suggestions for the item form. Nothing is
 * saved as an item until the person confirms the fields (POST …/items).
 */
export async function POST(req: NextRequest) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  const { scope, viewer } = s.ctx;
  const form = await readReceiptForm(req);
  if (!form.ok) return form.res;
  try {
    assertReceiptMeta(form.file.name, form.file.type, form.file.bytes.length);
    const claim = form.fields.claim_id
      ? await editableClaim(scope.dataId, form.fields.claim_id, viewer)
      : await openDraftFor(scope.dataId, { staffId: viewer.staffId, claimantUserId: scope.userId, source: "app", actorId: scope.userId });
    const attachment = await storeReceipt(scope.dataId, claim.id, form.file, scope.userId);
    const suggestion = await suggestFromReceipt(scope.dataId, form.file.bytes, attachment.content_type);
    return NextResponse.json({ claim_id: claim.id, attachment, suggestion }, { status: 201 });
  } catch (err) {
    return spendError(err, "spend.receipts.POST");
  }
}

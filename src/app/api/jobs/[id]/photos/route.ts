import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { paramId } from "@/lib/money/http";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments/types";
import { uploadAttachment } from "@/lib/attachments/store";
import { schedulingError } from "@/lib/scheduling/http";
import { getJobRow, updateChecklistItem } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/jobs/[id]/photos — multipart `file` (+ optional `item_id` to pin it to a checklist item). */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const id = await paramId(ctx);
    if (!(await getJobRow(scope.dataId, id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const form = await cappedRequest(req, MAX_ATTACHMENT_BYTES + 64 * 1024).formData().catch((err: unknown) => (isBodyTooLarge(err) ? "too_large" : null));
    if (form === "too_large") return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    if (!form) return NextResponse.json({ error: "invalid_form" }, { status: 400 });
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "file_required" }, { status: 400 });
    const attachment = await uploadAttachment(scope.dataId, { entityKind: "service_job", entityId: id, fileName: file.name, declaredType: file.type, bytes: Buffer.from(await file.arrayBuffer()), uploadedBy: scope.userId });
    const itemId = form.get("item_id");
    const job = typeof itemId === "string" && itemId ? await updateChecklistItem(scope.dataId, id, { item_id: itemId, photo_ids: [attachment.id] }, scope.userId) : null;
    return NextResponse.json({ attachment, job }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "jobs.photos.POST");
  }
}

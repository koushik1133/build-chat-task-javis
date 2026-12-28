import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments/types";
import { AttachmentError, uploadAttachment } from "@/lib/attachments/store";
import { CrewActionError, crewJobFor, resolveCrewToken } from "@/lib/crew";
import { JobError, updateChecklistItem } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

/** POST /api/m/[token]/photos — multipart `file`, `job_id`, optional `item_id`: a checklist photo from the field. */
export async function POST(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`crew-photo:${clientIp(req)}`, 30, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const t = await resolveCrewToken((await ctx.params).token).catch(() => null);
  if (!t) return NextResponse.json({ error: "not_found" }, { status: 404 });
  try {
    const form = await cappedRequest(req, MAX_ATTACHMENT_BYTES + 64 * 1024).formData().catch((err: unknown) => (isBodyTooLarge(err) ? "too_large" : null));
    if (form === "too_large") return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    if (!form) return NextResponse.json({ error: "invalid_form" }, { status: 400 });
    const file = form.get("file");
    const jobId = form.get("job_id");
    if (!(file instanceof File) || typeof jobId !== "string") return NextResponse.json({ error: "file and job_id are required" }, { status: 400 });
    if (!file.type.startsWith("image/")) return NextResponse.json({ error: "Only photos can be uploaded here." }, { status: 415 });
    const job = await crewJobFor(t, jobId);
    const attachment = await uploadAttachment(t.user_id, { entityKind: "service_job", entityId: job.id, fileName: file.name, declaredType: file.type, bytes: Buffer.from(await file.arrayBuffer()), uploadedBy: `crew:${t.id}` });
    const itemId = form.get("item_id");
    if (typeof itemId === "string" && itemId) await updateChecklistItem(t.user_id, job.id, { item_id: itemId, photo_ids: [attachment.id] }, `crew:${t.id}`);
    return NextResponse.json({ attachment: { id: attachment.id, file_name: attachment.file_name } }, { status: 201 });
  } catch (err) {
    if (err instanceof CrewActionError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof JobError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof AttachmentError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error("[crew] photo upload failed:", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

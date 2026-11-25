import { NextResponse, type NextRequest } from "next/server";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { AttachmentError, uploadAttachment } from "@/lib/attachments/store";
import { verifyTurnstile } from "@/lib/auth/turnstile";
import { NO_STORE, propertyErrorResponse } from "@/lib/property/http";
import { submitApplication } from "@/lib/property/leasing";
import { PublicApplication } from "@/lib/property/pure";
import { getUnitBySlug, resolveOrg } from "@/lib/property/store";
import { clientIp, rateLimitAllAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILES = 4;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_BODY = MAX_FILES * MAX_FILE + 64 * 1024;

const str = (v: FormDataEntryValue | null): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const int = (v: FormDataEntryValue | null): number | null => {
  const s = str(v);
  return s && /^\d{1,12}$/.test(s) ? Number(s) : null;
};

/**
 * POST /api/property/public/:org/:unit/apply — enquiry or application (multipart, up to four documents).
 * Rate-limited per IP, body capped while streaming, consent required, bot check when configured. Documents
 * go through the attachments library (allowed types, size, magic bytes). The answer is the same for a new
 * and a returning applicant.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ org: string; unit: string }> }) {
  const ip = clientIp(req);
  const { org, unit: slug } = await ctx.params;
  const rl = await rateLimitAllAsync(`prop:apply:${ip}`, [
    { name: "hour", limit: 10, windowMs: 60 * 60_000 },
    { name: `unit:${slug.slice(0, 60)}`, limit: 3, windowMs: 10 * 60_000 },
  ]);
  if (!rl.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BODY) return NextResponse.json({ error: "payload_too_large" }, { status: 413, headers: NO_STORE });
  try {
    const o = await resolveOrg(org);
    const unit = o ? await getUnitBySlug(o.dataId, slug) : null;
    if (!o || !unit || !unit.listed) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    let tooLarge = false;
    const form = await cappedRequest(req, MAX_BODY)
      .formData()
      .catch((err: unknown) => {
        tooLarge = isBodyTooLarge(err);
        return null;
      });
    if (tooLarge) return NextResponse.json({ error: "payload_too_large" }, { status: 413, headers: NO_STORE });
    if (!form) return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
    // Hidden field: people leave it empty.
    if (str(form.get("website"))) return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE });
    if (!(await verifyTurnstile(form.get("cf-turnstile-response"), ip))) return NextResponse.json({ error: "bot_check_failed" }, { status: 400, headers: NO_STORE });
    const parsed = PublicApplication.safeParse({
      kind: str(form.get("kind")) ?? "enquiry", full_name: str(form.get("full_name")) ?? "", email: str(form.get("email")) ?? "", phone: str(form.get("phone")) ?? null, message: str(form.get("message")) ?? null, move_in_date: str(form.get("move_in_date")) ?? null,
      household_size: int(form.get("household_size")), employment: str(form.get("employment")) ?? null, income_minor: int(form.get("income_minor")), consent: ["true", "on", "1"].includes(str(form.get("consent")) ?? ""),
    });
    if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400, headers: NO_STORE });
    const files = form.getAll("documents").filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length > MAX_FILES || files.some((f) => f.size > MAX_FILE)) return NextResponse.json({ error: "files_too_large" }, { status: 413, headers: NO_STORE });
    const app = await submitApplication(o.dataId, unit, parsed.data, { ip, ua: req.headers.get("user-agent")?.slice(0, 300) ?? null });
    let rejected = 0;
    for (const f of files) {
      try {
        await uploadAttachment(o.dataId, { entityKind: "property_application", entityId: app.id, fileName: f.name, declaredType: f.type || null, bytes: Buffer.from(await f.arrayBuffer()), visibility: "internal" });
      } catch (err) {
        if (!(err instanceof AttachmentError)) console.error("[property.apply] document failed:", err);
        rejected++;
      }
    }
    return NextResponse.json({ ok: true, files_rejected: rejected }, { status: 201, headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.public.apply");
  }
}

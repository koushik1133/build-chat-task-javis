import { NextResponse, type NextRequest } from "next/server";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments/types";
import { clientIp, rateLimitAllAsync } from "@/lib/request-limits";
import { verifyTurnstile } from "@/lib/auth/turnstile";
import { applyToPosting, ApplyFieldsSchema } from "@/lib/recruiting/applications";
import { getOpenPostingBySlug } from "@/lib/recruiting/postings";
import { RecruitingError } from "@/lib/recruiting/errors";
import { hrError } from "@/lib/recruiting/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" } as const;

type Ctx = { params: Promise<{ org: string; job: string }> };

const str = (v: FormDataEntryValue | null): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * POST /api/careers/[org]/[job]/apply — public application (multipart).
 * Rate-limited per IP, body capped while streaming, consent required,
 * Turnstile when configured, CV through the attachments lib (allowed types,
 * size cap, magic-byte sniffing). A repeat application by the same email
 * answers like a fresh one so the form cannot be used to probe who applied.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const ip = clientIp(req);
  const { org, job } = await ctx.params;
  const rl = await rateLimitAllAsync(`careers:apply:${ip}`, [
    { name: "hour", limit: 10, windowMs: 60 * 60_000 },
    { name: `job:${String(job).slice(0, 60)}`, limit: 3, windowMs: 10 * 60_000 },
  ]);
  if (!rl.allowed) return NextResponse.json({ error: "rate_limited", detail: "Too many applications — try again later" }, { status: 429, headers: NO_STORE });
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_ATTACHMENT_BYTES + 64 * 1024) return NextResponse.json({ error: "payload_too_large", detail: "CV must be 20 MB or smaller" }, { status: 413 });

  try {
    const o = await resolveOrgBySlug(String(org).slice(0, 80));
    const posting = o ? await getOpenPostingBySlug(o.dataId, String(job)) : null;
    if (!o || !posting) return NextResponse.json({ error: "not_found", detail: "This job is not accepting applications" }, { status: 404, headers: NO_STORE });

    let tooLarge = false;
    const form = await cappedRequest(req, MAX_ATTACHMENT_BYTES + 64 * 1024)
      .formData()
      .catch((err: unknown) => {
        tooLarge = isBodyTooLarge(err);
        return null;
      });
    if (tooLarge) return NextResponse.json({ error: "payload_too_large", detail: "CV must be 20 MB or smaller" }, { status: 413 });
    if (!form) return NextResponse.json({ error: "invalid_body", detail: "multipart/form-data expected" }, { status: 400 });

    // Honeypot: real browsers leave this hidden field empty.
    if (str(form.get("website"))?.trim()) return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE });
    if (!(await verifyTurnstile(form.get("cf-turnstile-response"), ip))) return NextResponse.json({ error: "bot_check_failed", detail: "Please complete the bot check" }, { status: 400 });

    let answers: unknown = {};
    const rawAnswers = str(form.get("answers"));
    if (rawAnswers) {
      try {
        answers = JSON.parse(rawAnswers);
      } catch {
        return NextResponse.json({ error: "invalid_body", detail: "answers must be JSON" }, { status: 400 });
      }
    }
    const consent = str(form.get("consent"));
    const parsed = ApplyFieldsSchema.safeParse({
      full_name: str(form.get("full_name")) ?? "",
      email: str(form.get("email")) ?? "",
      phone: str(form.get("phone"))?.trim() || null,
      location: str(form.get("location"))?.trim() || null,
      links: form.getAll("links").filter((v): v is string => typeof v === "string" && v.trim().length > 0),
      cover_letter: str(form.get("cover_letter"))?.trim() || null,
      answers,
      consent: consent === "true" || consent === "on" || consent === "1",
    });
    if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400 });

    const file = form.get("cv");
    const cv = file instanceof File && file.size > 0 ? { fileName: file.name, declaredType: file.type || null, bytes: Buffer.from(await file.arrayBuffer()) } : null;
    try {
      await applyToPosting(o.dataId, posting, parsed.data, cv, { source: "careers", ip, userAgent: req.headers.get("user-agent") });
    } catch (err) {
      if (err instanceof RecruitingError && err.status === 409) return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE });
      throw err;
    }
    return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE });
  } catch (err) {
    if (err instanceof Error && err.name === "AttachmentError") {
      const status = (err as { status?: number }).status ?? 415;
      return NextResponse.json({ error: "invalid_file", detail: err.message }, { status });
    }
    return hrError(err, "careers.apply.POST");
  }
}

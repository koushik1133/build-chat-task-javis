import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments/types";
import { verifyTurnstile } from "@/lib/auth/turnstile";
import { formNotFound, NO_STORE, publicForm, publicFormError } from "@/lib/forms/http";
import { submitForm } from "@/lib/forms/submit";
import { safeRedirect, type FormDTO } from "@/lib/forms/types";
import { clientIp, rateLimitAllAsync, rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const maxDuration = 60;

type Ctx = { params: Promise<{ org: string; slug: string }> };
const TEXT_LIMIT = 256 * 1024;
const FORM_HOURLY = 1000;

const str = (v: FormDataEntryValue | null): string => (typeof v === "string" ? v : "");
const tooMany = () => NextResponse.json({ error: "rate_limited", detail: "Too many answers. Try again later." }, { status: 429, headers: NO_STORE });
const tooLarge = () => NextResponse.json({ error: "payload_too_large", detail: "Files must be 20 MB or smaller in total" }, { status: 413, headers: NO_STORE });

function jsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function thanks(form: FormDTO, orgSlug: string): NextResponse {
  const booking = form.settings.actions.booking_type;
  return NextResponse.json(
    { ok: true, thanks: form.settings.thanks, redirect_url: safeRedirect(form.settings.redirect_url), booking_url: booking ? `/book/${encodeURIComponent(orgSlug)}/${encodeURIComponent(booking)}` : null },
    { status: 201, headers: NO_STORE }
  );
}

/**
 * POST /api/f/[org]/[slug]: public submission (multipart). Rate limited per
 * caller and per form, body capped while streaming, hidden trap field, bot
 * check when configured. The answer is the same for new and known senders.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const ip = clientIp(req);
  const params = await ctx.params;
  const rl = await rateLimitAllAsync(`form:submit:${ip}`, [
    { name: "hour", limit: 40, windowMs: 60 * 60_000 },
    { name: `f:${String(params.org).slice(0, 80)}/${String(params.slug).slice(0, 60)}`, limit: 8, windowMs: 10 * 60_000 },
  ]);
  if (!rl.allowed) return tooMany();
  try {
    const found = await publicForm(params);
    if (!found) return formNotFound();
    const { org, form } = found;
    const hasFiles = form.definition.steps.some((s) => s.fields.some((f) => f.type === "file"));
    const cap = hasFiles ? MAX_ATTACHMENT_BYTES + TEXT_LIMIT : TEXT_LIMIT;
    if (Number(req.headers.get("content-length") ?? "0") > cap) return tooLarge();
    let over = false;
    const data = await cappedRequest(req, cap)
      .formData()
      .catch((err: unknown) => {
        over = isBodyTooLarge(err);
        return null;
      });
    if (over) return tooLarge();
    if (!data) return NextResponse.json({ error: "invalid_body", detail: "multipart/form-data expected" }, { status: 400, headers: NO_STORE });

    // People never see this field; a filled one is a bot, answered as if it worked.
    if (str(data.get("website")).trim()) return thanks(form, org.slug);
    if (!(await verifyTurnstile(data.get("cf-turnstile-response"), ip))) return NextResponse.json({ error: "bot_check_failed", detail: "Please complete the bot check" }, { status: 400, headers: NO_STORE });
    if (!(await rateLimitAsync(`form:all:${form.id}`, FORM_HOURLY, 60 * 60_000)).allowed) return tooMany();

    const answers = jsonObject(str(data.get("answers")));
    const link = jsonObject(str(data.get("params")));
    if (!answers || !link) return NextResponse.json({ error: "invalid_body", detail: "answers must be a JSON object" }, { status: 400, headers: NO_STORE });
    const key = str(data.get("submit_key"));
    const files = [];
    for (const [name, value] of data.entries()) {
      if (!name.startsWith("file:") || !(value instanceof File) || value.size === 0) continue;
      if (files.length >= 5) return NextResponse.json({ error: "invalid_body", detail: "Too many files" }, { status: 400, headers: NO_STORE });
      files.push({ key: name.slice(5, 60), fileName: value.name, declaredType: value.type || null, bytes: Buffer.from(await value.arrayBuffer()) });
    }
    await submitForm(org.dataId, form, {
      submitKey: /^[A-Za-z0-9-]{16,64}$/.test(key) ? key : randomUUID(),
      answers,
      params: link,
      files,
      ip: ip === "unknown" ? null : ip,
      userAgent: req.headers.get("user-agent"),
      language: str(data.get("language")).slice(0, 20) || null,
    });
    return thanks(form, org.slug);
  } catch (err) {
    return publicFormError(err, "form.submit");
  }
}

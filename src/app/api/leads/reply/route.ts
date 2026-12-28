import { NextResponse } from "next/server";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { sendDirectEmail } from "@/lib/notifications/direct";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { optedOutOf } from "@/lib/notifications/optouts";
import { notAnId } from "@/lib/crm/convert";
import { rateLimitAsync } from "@/lib/request-limits";
import { parseLeadData } from "@/lib/leads/parse";

export const dynamic = "force-dynamic";

const Body = z
  .object({
    leadId: z.string().min(1).max(100),
    channel: z.enum(["email", "sms"]),
    subject: z.string().trim().max(200).optional(),
    body: z.string().trim().min(1).max(2000),
  })
  .strict();

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * POST /api/leads/reply {leadId, channel: "email" | "sms", subject?, body} — answer an enquiry by email or text.
 * The enquiry must belong to this workspace; the address or number comes from the stored enquiry, never from the request.
 */
export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "leads", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: "Write a message first." }, { status: 400 });
  const { leadId, channel, subject, body } = parsed.data;
  if (!(await rateLimitAsync(`lead-reply:${scope.dataId}`, 60, 60 * 60 * 1000)).allowed) return NextResponse.json({ error: "rate_limited", detail: "Too many replies this hour." }, { status: 429 });

  const lead = await queryOne<{ id: string; data: string | null }>(`SELECT id, data FROM site_leads WHERE id = $1 AND user_id = $2`, [leadId, scope.dataId]).catch(notAnId);
  if (!lead) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const f = parseLeadData(lead.data);

  if (channel === "email") {
    if (!f.email) return NextResponse.json({ error: "no_email", detail: "This enquiry has no email address." }, { status: 400 });
    // Someone who asked for no email (or asked to be erased) gets none, even as a reply to their own enquiry.
    if (await optedOutOf(scope.dataId, "email", { email: f.email })) return NextResponse.json({ error: "opted_out", detail: "This person asked not to be emailed." }, { status: 409 });
    const result = await sendDirectEmail(scope.dataId, "lead.reply", { to: f.email, subject: subject || "Thanks for getting in touch", html: `<div style="font-family:sans-serif;line-height:1.6">${esc(body).replace(/\r?\n/g, "<br>")}</div>` });
    if (result.limited) return NextResponse.json({ error: "daily_limit", detail: result.message }, { status: 429 });
    if (!result.success) return NextResponse.json({ error: "send_failed", detail: result.message }, { status: 502 });
  } else {
    if (!f.phone) return NextResponse.json({ error: "no_phone", detail: "This enquiry has no phone number." }, { status: 400 });
    const digits = f.phone.replace(/\D/g, "");
    // The opt-out list, erasure, a withdrawn choice and a STOP reply all count; any doubt counts as opted out.
    if (await optedOutOf(scope.dataId, "sms", { phone: f.phone })) return NextResponse.json({ error: "opted_out", detail: "This person asked not to be texted." }, { status: 409 });
    await enqueueNotification(scope.dataId, { channel: "sms", recipient: f.phone.startsWith("+") ? `+${digits}` : digits, body, data: { kind: "lead.reply", lead_id: lead.id } });
  }

  await query(`UPDATE site_leads SET status = CASE WHEN COALESCE(status, 'new') = 'converted' THEN status ELSE 'sent' END, sent_at = NOW() WHERE id = $1 AND user_id = $2`, [lead.id, scope.dataId]);
  return NextResponse.json({ ok: true, channel });
}

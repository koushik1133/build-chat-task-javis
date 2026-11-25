import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(200),
  business: z.string().trim().max(160).optional(),
  message: z.string().trim().min(10).max(4000),
  /** Honeypot: people never see it. */
  website: z.string().max(200).optional(),
}).strict();

const NO_SITE = "00000000-0000-0000-0000-000000000000";

/** Public contact form. Lands as a lead in the workspace named by SITE_CONTACT_ORG. */
export async function POST(req: Request) {
  const [ip, all] = await Promise.all([rateLimitAsync(`site-contact:${clientIp(req)}`, 5, 3_600_000), rateLimitAsync("site-contact:all", 200, 3_600_000)]);
  if (!ip.allowed || !all.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "3600" } });
  const text = await readCappedText(req, 16_000);
  if (text === null) return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const body = Body.safeParse(json);
  if (!body.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  if (body.data.website) return NextResponse.json({ ok: true });
  const org = process.env.SITE_CONTACT_ORG?.trim();
  if (!org) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  try {
    const { name, email, business, message } = body.data;
    await query(`INSERT INTO site_leads (id, site_id, user_id, data, status, created_at) VALUES ($1, $2, $3, $4, 'new', NOW())`, [randomUUID(), NO_SITE, org, JSON.stringify({ name, email, company: business ?? null, message, source: "website contact" })]);
    await enqueueNotification(org, { channel: "in_app", recipient: org, subject: "New website enquiry", body: `${name}${business ? `, ${business}` : ""}`, data: { url: "/leads", kind: "site.contact" } }).catch(() => undefined);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (err) {
    console.error("[site/contact]", err);
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}

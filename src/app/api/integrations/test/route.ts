import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { sendEmailUnified } from "@/lib/email-sender";
import { queryOne } from "@/lib/dsql";
import {
  getUserIntegrations,
  isPlatformEmailAvailable,
  resolveSlackWebhook,
  upsertUserIntegrations,
  toPublicView,
  isValidSlackWebhook,
} from "@/lib/user-integrations";

export async function POST(req: Request) {
  let scope;
  try { scope = await requireScope({ area: "settings", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const rawBody = await req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  const body = rawBody;
  const { type } = body;
  let integrations = await getUserIntegrations(scope.dataId);

  if (type === "slack") {
    const incoming = body.slack_webhook_url?.trim();
    if (incoming && !incoming.includes("***") && isValidSlackWebhook(incoming)) {
      const saved = await upsertUserIntegrations(scope.dataId, {
        slack_webhook_url: incoming,
        slack_channel_name: body.slack_channel_name,
      });
      if (!saved) {
        return NextResponse.json({
          success: false,
          message: "Could not save Slack connection",
          detail: "Please try again in a moment.",
        });
      }
      integrations = saved;
    }

    const url = resolveSlackWebhook(integrations, incoming);
    if (!url) {
      return NextResponse.json({
        success: false,
        message: "Paste your Slack webhook URL, then click Connect & test Slack.",
      });
    }

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "✅ *KernelHub is connected!* You'll receive automation alerts in this channel.",
      }),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      return NextResponse.json({ success: false, message: "Slack test failed", detail: errBody.slice(0, 200) });
    }
    return NextResponse.json({
      success: true,
      message: "Slack connected — test message sent to your channel",
      integrations: toPublicView(integrations),
    });
  }

  if (type === "email") {
    if (!isPlatformEmailAvailable()) {
      return NextResponse.json({
        success: false,
        message: "Email is not enabled yet",
        detail: "Your KernelHub admin needs to configure the platform email (one-time setup).",
      });
    }
    if (!integrations?.email_verified || !integrations.email_default_to?.trim()) {
      return NextResponse.json({
        success: false,
        message: "Verify your email first",
        detail: "Send a verification code and enter it before testing.",
      });
    }
    const to = integrations.email_default_to.trim();
    const emailRes = await sendEmailUnified({
      to,
      subject: "KernelHub — email connection test",
      html: `<div style="font-family:sans-serif;line-height:1.6">
        <h2>You're all set!</h2>
        <p>KernelHub will send automation emails to this verified address.</p>
      </div>`,
      fromName: integrations.email_from_name,
    });

    if (!emailRes.success) {
      const raw = emailRes.detail ?? emailRes.message;
      const isSandboxError = /your own email address/i.test(raw) || 
        /verify a domain/i.test(raw) || 
        /sandbox/i.test(raw);

      if (isSandboxError && process.env.NODE_ENV !== "production") {
        return NextResponse.json({
          success: true,
          message: `Test email simulated for ${to}`,
          detail: "Email is in test mode, so nothing was delivered.",
        });
      }

      console.error("[integrations/test] email failed:", raw);
      return NextResponse.json({
        success: false,
        message: "Email test failed",
        detail: "We could not deliver to that address. Ask the team that runs KernelHub to check the email setup.",
      });
    }

    return NextResponse.json({ success: true, message: `Test email sent to ${to}` });
  }

  if (type === "notification") {
    const row = await queryOne<{ id: string; title: string; body: string | null; read: boolean; created_at: string }>(
      `INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)
       RETURNING id, title, body, read, created_at`,
      [scope.dataId, "KernelHub connection test", "Website notifications are working — check the bell icon."]
    ).catch(() => null);
    if (!row) {
      return NextResponse.json({ success: false, message: "Failed to create notification" });
    }
    return NextResponse.json({
      success: true,
      message: "Test notification created — check the bell icon",
      notification: row,
    });
  }

  return NextResponse.json({ error: "Unknown test type" }, { status: 400 });
}

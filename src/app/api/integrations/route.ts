import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import {
  getUserIntegrations,
  toPublicView,
  upsertUserIntegrations,
} from "@/lib/user-integrations";
import { samePhoneNumber } from "@/lib/phone-number";

export async function GET() {
  let scope;
  try { scope = await requireScope({ area: "settings", edit: false }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const row = await getUserIntegrations(scope.dataId);
  return NextResponse.json({ integrations: toPublicView(row) });
}

export async function PATCH(req: Request) {
  let scope;
  try { scope = await requireScope({ area: "settings", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Request body must be a JSON object." }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  // Only forward well-typed fields; anything else is treated as "not provided"
  // so it keeps the stored value rather than overwriting it with garbage.
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);

  // Incoming texts and calls are routed by this number and nothing here can prove who it belongs to, so whoever runs
  // the system connects it. A workspace may remove its number, or send back the one it already has.
  const wanted = str(b.twilio_from_number)?.trim();
  // The same goes for the publishing profile: every workspace shares one publishing key, so a profile name is all it
  // takes to post to the social accounts behind it.
  const wantedProfile = str(b.upload_post_profile)?.trim();
  const current = wanted || wantedProfile ? await getUserIntegrations(scope.dataId) : null;
  if (wantedProfile && wantedProfile !== current?.upload_post_profile?.trim()) {
    return NextResponse.json(
      { error: "Publishing profiles are connected by the team that runs KernelHub. Ask them to add yours." },
      { status: 403 }
    );
  }
  if (wanted) {
    if (wanted !== current?.twilio_from_number && !samePhoneNumber(wanted, current?.twilio_from_number)) {
      return NextResponse.json(
        { error: "Phone numbers are connected by the team that runs KernelHub. Ask them to add this one." },
        { status: 403 }
      );
    }
  }

  const row = await upsertUserIntegrations(scope.dataId, {
    slack_webhook_url: str(b.slack_webhook_url),
    slack_channel_name: str(b.slack_channel_name),
    email_from_name: str(b.email_from_name),
    // A number sent back unchanged is left exactly as stored.
    twilio_from_number: wanted === "" ? "" : undefined,
    messaging_auto_reply: bool(b.messaging_auto_reply),
    upload_post_profile: wantedProfile === "" ? "" : undefined,
  });

  if (!row) {
    return NextResponse.json({
      error: "Failed to save connections",
      detail: "Please try again in a moment.",
    }, { status: 500 });
  }

  return NextResponse.json({ integrations: toPublicView(row) });
}

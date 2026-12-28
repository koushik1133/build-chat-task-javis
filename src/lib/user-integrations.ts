import { createHash, randomInt } from "crypto";
import { queryOne } from "@/lib/dsql";
import { sendEmailUnified } from "@/lib/email-sender";
import { normalisePhoneNumber, PHONE_DIGITS_SQL, samePhoneNumber } from "@/lib/phone-number";
import { rateLimitAsync } from "@/lib/request-limits";

export type UserIntegrations = {
  user_id: string;
  slack_webhook_url: string | null;
  slack_channel_name: string | null;
  slack_connected_at: string | null;
  email_default_to: string | null;
  email_from_name: string | null;
  email_connected_at: string | null;
  email_verified: boolean | null;
  email_pending: string | null;
  email_verify_code: string | null;
  email_verify_expires: string | null;
  twilio_from_number: string | null;
  messaging_auto_reply: boolean | null;
  upload_post_profile: string | null;
};

export type IntegrationsPublic = {
  slack_connected: boolean;
  slack_channel_name: string | null;
  slack_webhook_masked: string | null;
  email_connected: boolean;
  email_verified: boolean;
  email_pending: string | null;
  email_default_to: string | null;
  email_from_name: string | null;
  email_available: boolean;
  notifications_enabled: boolean;
  twilio_from_number: string | null;
  messaging_auto_reply: boolean;
  upload_post_profile: string | null;
  /** True when the platform-wide UPLOAD_POST_API_KEY is set, so publishing can actually run. */
  publishing_available: boolean;
};

export function isPublishingAvailable(): boolean {
  return !!process.env.UPLOAD_POST_API_KEY?.trim();
}

export function isValidSlackWebhook(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.hostname === "hooks.slack.com" && u.pathname.startsWith("/services/");
  } catch {
    return false;
  }
}

export function maskWebhookUrl(url: string | null): string | null {
  if (!url?.trim()) return null;
  if (url.includes("***")) return url;
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.split("/").slice(0, 2).join("/")}/***/***/***`;
  } catch {
    return "https://hooks.slack.com/services/***/***/***";
  }
}

export function isPlatformEmailAvailable(): boolean {
  if (process.env.EMAIL_PROVIDER === "gmail") {
    return !!((process.env.GMAIL_USER || process.env.SMTP_USER) && (process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASSWORD));
  }
  return !!process.env.RESEND_API_KEY?.trim();
}

export function platformFromAddress(fromName?: string | null): string {
  const base = process.env.RESEND_FROM ?? "KernelHub <onboarding@resend.dev>";
  if (!fromName?.trim()) return base;

  const match = base.match(/<([^>]+)>/);
  const email = match?.[1] ?? base;
  return `${fromName.trim()} via KernelHub <${email}>`;
}

export function isSandboxSender(fromAddress: string | null | undefined): boolean {
  if (!fromAddress) return false;
  return fromAddress.toLowerCase().includes("onboarding@resend.dev") || fromAddress.toLowerCase().includes("resend.dev");
}


export async function getUserIntegrations(userId: string): Promise<UserIntegrations | null> {
  return queryOne<UserIntegrations>(
    `SELECT user_id, slack_webhook_url, slack_channel_name, slack_connected_at,
            email_default_to, email_from_name, email_connected_at,
            email_verified, email_pending, email_verify_code, email_verify_expires,
            twilio_from_number, messaging_auto_reply, upload_post_profile
     FROM user_integrations WHERE user_id = $1`,
    [userId]
  ).catch(() => null);
}

/**
 * The publishing profile this workspace may post through. Names saved before only the operator could set them may have
 * been typed by a workspace they do not belong to. When two workspaces hold the same one nothing here can tell which is
 * right, so neither may use it until the operator removes it from the wrong one.
 */
export async function publishingProfile(userId: string): Promise<{ profile: string | null; disputed: boolean }> {
  const row = await queryOne<{ upload_post_profile: string | null }>(
    `SELECT upload_post_profile FROM user_integrations WHERE user_id = $1`,
    [userId]
  );
  const profile = row?.upload_post_profile?.trim() || null;
  if (!profile) return { profile: null, disputed: false };
  const other = await queryOne<{ user_id: string }>(
    `SELECT user_id FROM user_integrations WHERE LOWER(TRIM(upload_post_profile)) = LOWER($1) AND user_id <> $2 LIMIT 1`,
    [profile, userId]
  );
  return other ? { profile: null, disputed: true } : { profile, disputed: false };
}

export function toPublicView(row: UserIntegrations | null): IntegrationsPublic {
  const verified = !!row?.email_verified && !!row?.email_default_to?.trim();
  return {
    slack_connected: !!row?.slack_webhook_url?.trim(),
    slack_channel_name: row?.slack_channel_name ?? null,
    slack_webhook_masked: maskWebhookUrl(row?.slack_webhook_url ?? null),
    email_connected: verified,
    email_verified: verified,
    email_pending: row?.email_pending ?? null,
    email_default_to: verified ? row?.email_default_to ?? null : null,
    email_from_name: row?.email_from_name ?? null,
    email_available: isPlatformEmailAvailable(),
    notifications_enabled: true,
    twilio_from_number: row?.twilio_from_number ?? null,
    messaging_auto_reply: !!row?.messaging_auto_reply,
    upload_post_profile: row?.upload_post_profile?.trim() || null,
    publishing_available: isPublishingAvailable(),
  };
}

export async function upsertUserIntegrations(
  userId: string,
  patch: {
    slack_webhook_url?: string | null;
    slack_channel_name?: string | null;
    email_from_name?: string | null;
    twilio_from_number?: string | null;
    messaging_auto_reply?: boolean;
    upload_post_profile?: string | null;
  }
): Promise<UserIntegrations | null> {
  const existing = await getUserIntegrations(userId);

  let slackUrl = existing?.slack_webhook_url ?? null;
  if (patch.slack_webhook_url !== undefined) {
    const incoming = patch.slack_webhook_url?.trim() ?? "";
    if (incoming && !incoming.includes("***") && isValidSlackWebhook(incoming)) {
      slackUrl = incoming;
    } else if (incoming === "") {
      slackUrl = null;
    }
  }

  const emailFromName = patch.email_from_name !== undefined
    ? (patch.email_from_name?.trim() || null)
    : (existing?.email_from_name ?? null);

  const slackChannel = patch.slack_channel_name !== undefined
    ? (patch.slack_channel_name?.trim() || null)
    : (existing?.slack_channel_name ?? null);

  // undefined → keep what's stored; "" → clear; otherwise trim and store.
  const uploadPostProfile = patch.upload_post_profile !== undefined
    ? (patch.upload_post_profile?.trim() || null)
    : (existing?.upload_post_profile ?? null);

  // A number belongs to one workspace only: incoming texts and calls are routed by it.
  let fromNumber = existing?.twilio_from_number ?? null;
  if (patch.twilio_from_number !== undefined && patch.twilio_from_number !== fromNumber) {
    const incoming = patch.twilio_from_number?.trim() ?? "";
    const tidy = normalisePhoneNumber(incoming);
    if (incoming && !tidy) return null;
    if (tidy && !samePhoneNumber(tidy, fromNumber)) {
      const holder = await queryOne<{ user_id: string }>(
        `SELECT user_id FROM user_integrations WHERE ${PHONE_DIGITS_SQL} = $1 AND user_id <> $2 LIMIT 1`,
        [tidy.slice(1), userId]
      );
      if (holder) return null;
    }
    fromNumber = tidy;
  }

  const slackConnectedAt = slackUrl && !existing?.slack_webhook_url
    ? new Date().toISOString()
    : (existing?.slack_connected_at ?? (slackUrl ? new Date().toISOString() : null));

  if (existing) {
    return queryOne<UserIntegrations>(
      `UPDATE user_integrations SET
         slack_webhook_url = $2, slack_channel_name = $3, slack_connected_at = $4,
         email_from_name = $5, twilio_from_number = $6, messaging_auto_reply = $7,
         upload_post_profile = $8, updated_at = NOW()
       WHERE user_id = $1 RETURNING *`,
      [
        userId, slackUrl, slackChannel, slackConnectedAt, emailFromName,
        fromNumber,
        patch.messaging_auto_reply !== undefined ? patch.messaging_auto_reply : (existing.messaging_auto_reply ?? false),
        uploadPostProfile,
      ]
    ).catch(() => null);
  }

  return queryOne<UserIntegrations>(
    `INSERT INTO user_integrations
       (user_id, slack_webhook_url, slack_channel_name, slack_connected_at, email_from_name,
        twilio_from_number, messaging_auto_reply, upload_post_profile)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [
      userId, slackUrl, slackChannel, slackConnectedAt, emailFromName,
      fromNumber,
      patch.messaging_auto_reply ?? false,
      uploadPostProfile,
    ]
  ).catch(() => null);
}

function generateOtp(): string {
  return String(randomInt(100000, 1000000));
}

/** Wrong codes allowed before a new one has to be sent. */
export const EMAIL_CODE_MAX_TRIES = 5;

const HOUR = 60 * 60 * 1000;
const CANNOT_SEND = "We could not send a code to that address. Ask the team that runs KernelHub to check the email setup.";

/** Codes go to addresses nobody has proved yet, so both the sender and the inbox are limited. */
async function mayEmailCode(userId: string, address: string): Promise<boolean> {
  const inbox = createHash("sha256").update(address).digest("hex").slice(0, 32);
  const workspace = await rateLimitAsync(`email-code:ws:${userId}`, 5, HOUR);
  if (!workspace.allowed) return false;
  const hourly = await rateLimitAsync(`email-code:to:${inbox}`, 3, HOUR);
  if (!hourly.allowed) return false;
  return (await rateLimitAsync(`email-code:to-day:${inbox}`, 10, 24 * HOUR)).allowed;
}

export async function startEmailVerification(
  userId: string,
  email: string,
  fromName?: string | null
): Promise<{ ok: boolean; error?: string; limited?: boolean; simulated?: boolean; code?: string }> {
  if (!isPlatformEmailAvailable()) {
    return { ok: false, error: "Email is not switched on yet." };
  }

  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(normalized)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  if (!(await mayEmailCode(userId, normalized))) {
    return { ok: false, limited: true, error: "Too many codes have been sent. Please wait an hour and try again." };
  }

  const code = generateOtp();
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const existing = await getUserIntegrations(userId);

  let simulated = false;

  // No sender name here: the address has not agreed to hear from this workspace.
  const emailRes = await sendEmailUnified({
    to: normalized,
    subject: `${code} is your KernelHub verification code`,
    html: `<div style="font-family:sans-serif;line-height:1.6;max-width:420px">
      <h2>Verify your email</h2>
      <p>Enter this code in KernelHub to confirm <strong>${normalized.replace(/&/g, "&amp;")}</strong>:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:4px;margin:24px 0">${code}</p>
      <p style="color:#888;font-size:12px">Expires in 10 minutes. If you didn't request this, ignore this email.</p>
    </div>`,
  });

  if (!emailRes.success) {
    const raw = emailRes.detail ?? emailRes.message;
    console.log("[startEmailVerification] Email sending failed:", raw);
    const isSandboxError = /your own email address/i.test(raw) ||
      /verify a domain/i.test(raw) ||
      /sandbox/i.test(raw);
    // Showing the code on screen is a developer's shortcut. On a live server it would let anyone "prove" any address.
    if (!isSandboxError || process.env.NODE_ENV === "production") return { ok: false, error: CANNOT_SEND };
    simulated = true;
  }

  const saved = await (existing
    ? queryOne(
        `UPDATE user_integrations SET
           email_pending = $2, email_verify_code = $3, email_verify_expires = $4, email_verify_attempts = 0,
           email_from_name = COALESCE($5, email_from_name), email_verified = false,
           updated_at = NOW()
         WHERE user_id = $1 RETURNING user_id`,
        [userId, normalized, code, expires, fromName?.trim() || null]
      )
    : queryOne(
        `INSERT INTO user_integrations
           (user_id, email_pending, email_verify_code, email_verify_expires, email_from_name, email_verified, email_verify_attempts)
         VALUES ($1, $2, $3, $4, $5, false, 0) RETURNING user_id`,
        [userId, normalized, code, expires, fromName?.trim() || null]
      )
  ).catch((err) => {
    console.error("[startEmailVerification] could not save the code:", err);
    return null;
  });
  if (!saved) return { ok: false, error: "Could not start the check. Please try again." };

  return { ok: true, simulated, code };
}

export async function confirmEmailVerification(
  userId: string,
  code: string
): Promise<{ ok: boolean; row?: UserIntegrations | null; error?: string }> {
  // The try is counted before the code is looked at, so guesses sent at the same moment are counted too.
  const row = await queryOne<{ email_pending: string | null; email_verify_code: string; email_verify_expires: string | null }>(
    `UPDATE user_integrations SET email_verify_attempts = COALESCE(email_verify_attempts, 0) + 1, updated_at = NOW()
     WHERE user_id = $1 AND email_verify_code IS NOT NULL AND COALESCE(email_verify_attempts, 0) < $2
     RETURNING email_pending, email_verify_code, email_verify_expires`,
    [userId, EMAIL_CODE_MAX_TRIES]
  );
  if (!row) {
    const current = await getUserIntegrations(userId);
    return current?.email_verify_code
      ? { ok: false, error: "Too many wrong tries. Send a new code." }
      : { ok: false, error: "No verification in progress. Send a new code first." };
  }
  if (!row.email_pending) return { ok: false, error: "No verification in progress. Send a new code first." };
  if (row.email_verify_code !== code.trim()) {
    return { ok: false, error: "Incorrect code. Check your email and try again." };
  }
  if (row.email_verify_expires && new Date(row.email_verify_expires) < new Date()) {
    return { ok: false, error: "Code expired. Send a new verification code." };
  }

  const updated = await queryOne<UserIntegrations>(
    `UPDATE user_integrations SET
       email_default_to = email_pending,
       email_pending = NULL,
       email_verify_code = NULL,
       email_verify_expires = NULL,
       email_verified = true,
       email_connected_at = NOW(),
       updated_at = NOW()
     WHERE user_id = $1 AND email_verify_code = $2 RETURNING *`,
    [userId, row.email_verify_code]
  ).catch(() => null);

  if (!updated) return { ok: false, error: "Could not save verified email." };
  return { ok: true, row: updated };
}

export function resolveSlackWebhook(
  integrations: UserIntegrations | null,
  override?: string | null
): string | null {
  const incoming = override?.trim();
  if (incoming && !incoming.includes("***") && isValidSlackWebhook(incoming)) {
    return incoming;
  }
  return integrations?.slack_webhook_url?.trim() || null;
}

export function mergeActionWithIntegrations(
  actionType: string,
  config: { webhook_url?: string; to?: string; [key: string]: unknown },
  integrations: UserIntegrations | null
) {
  const merged = { ...config };
  if (actionType === "Send Slack Message" && !merged.webhook_url?.trim()) {
    merged.webhook_url = integrations?.slack_webhook_url ?? undefined;
  }
  if (actionType === "Send Email" && !merged.to?.trim()) {
    if (integrations?.email_verified) {
      merged.to = integrations.email_default_to ?? undefined;
    }
  }
  return merged;
}

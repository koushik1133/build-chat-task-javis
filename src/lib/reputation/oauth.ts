import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { oauthStateSecret } from "@/lib/mail/oauth";

/** CSRF state for connecting a review source: signed, short-lived and bound to the org that started it. */

export const REVIEW_STATE_COOKIE = "kh_review_oauth";
const TTL_MS = 10 * 60_000;

const sign = (payload: string, dataId: string): string => createHmac("sha256", oauthStateSecret()).update(`reviews|${dataId}|${payload}`).digest("base64url");

export function createReviewState(dataId: string, now = Date.now()): string {
  const payload = `${now}.${randomBytes(16).toString("base64url")}`;
  return `${payload}.${sign(payload, dataId)}`;
}

export function verifyReviewState(state: string | null, cookie: string | null | undefined, dataId: string, now = Date.now()): boolean {
  if (!state || !cookie || state.length > 300) return false;
  const a = Buffer.from(state);
  const b = Buffer.from(cookie);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const [ts, nonce, sig] = state.split(".");
  if (!ts || !nonce || !sig) return false;
  const issued = Number(ts);
  if (!Number.isFinite(issued) || now - issued > TTL_MS || issued > now + 60_000) return false;
  const want = Buffer.from(sign(`${ts}.${nonce}`, dataId));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

export function reviewRedirectUri(requestUrl: string): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, "");
  return `${configured || new URL(requestUrl).origin}/api/reputation/oauth/callback`;
}

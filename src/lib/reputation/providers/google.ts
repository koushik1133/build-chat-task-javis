import type { ReviewAuth, ReviewProvider } from "./types";

/**
 * Google Business Profile over REST. Uses the same OAuth client as mail and calendar
 * (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) with the business.manage scope.
 */

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ACCOUNTS = "https://mybusinessaccountmanagement.googleapis.com/v1";
const INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";
const REVIEWS = "https://mybusiness.googleapis.com/v4";
const SCOPE = "https://www.googleapis.com/auth/business.manage";
const TIMEOUT = 15_000;
const STARS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

const clientId = () => process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
const clientSecret = () => process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";

async function token(params: Record<string, string>): Promise<ReviewAuth> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId(), client_secret: clientSecret(), ...params }).toString(),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) throw new Error(data.error_description ?? data.error ?? `Token endpoint returned ${res.status}`);
  return { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + Math.max(60, data.expires_in ?? 3600) * 1000 - 30_000 };
}

async function fresh(auth: ReviewAuth): Promise<{ auth: ReviewAuth; changed: boolean }> {
  if (auth.access_token && (auth.expires_at ?? 0) > Date.now()) return { auth, changed: false };
  if (!auth.refresh_token) throw new Error("The connection expired. Connect again.");
  const next = await token({ grant_type: "refresh_token", refresh_token: auth.refresh_token });
  return { auth: { ...next, refresh_token: next.refresh_token ?? auth.refresh_token }, changed: true };
}

async function api<T>(auth: ReviewAuth, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${auth.access_token ?? ""}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`The review service returned ${res.status}`);
  return (await res.json()) as T;
}

const REF = /^[A-Za-z0-9/_-]{1,200}$/;
function ref(v: string): string {
  if (!REF.test(v) || v.includes("..")) throw new Error("Invalid location");
  return v;
}

export const googleProvider: ReviewProvider = {
  id: "google",
  label: "Google Business Profile",
  configured: () => Boolean(clientId() && clientSecret()),
  unavailableReason: () => (clientId() && clientSecret() ? null : "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to connect."),
  authorizeUrl(state, redirectUri) {
    return `${AUTH_URL}?${new URLSearchParams({ client_id: clientId(), redirect_uri: redirectUri, response_type: "code", scope: SCOPE, access_type: "offline", prompt: "consent", state }).toString()}`;
  },
  exchangeCode: (code, redirectUri) => token({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
  async listLocations(input) {
    const { auth, changed } = await fresh(input);
    const accounts = await api<{ accounts?: Array<{ name: string }> }>(auth, `${ACCOUNTS}/accounts`);
    const locations = [];
    for (const a of (accounts.accounts ?? []).slice(0, 10)) {
      const r = await api<{ locations?: Array<{ name: string; title?: string; metadata?: { newReviewUri?: string; mapsUri?: string } }> }>(auth, `${INFO}/${ref(a.name)}/locations?readMask=name,title,metadata&pageSize=100`);
      for (const l of r.locations ?? []) locations.push({ account_ref: a.name, location_ref: l.name, name: l.title ?? l.name, public_url: l.metadata?.newReviewUri ?? l.metadata?.mapsUri ?? null });
    }
    return { locations, auth: changed ? auth : undefined };
  },
  async listReviews(input, source, cursor) {
    const { auth, changed } = await fresh(input);
    const q = new URLSearchParams({ pageSize: "50", orderBy: "updateTime desc" });
    if (cursor) q.set("pageToken", cursor);
    const r = await api<{ reviews?: Array<{ reviewId: string; reviewer?: { displayName?: string }; starRating?: string; comment?: string; createTime?: string; reviewReply?: { comment?: string } }>; nextPageToken?: string }>(
      auth,
      `${REVIEWS}/${ref(source.account_ref)}/${ref(source.location_ref)}/reviews?${q.toString()}`
    );
    const reviews = (r.reviews ?? []).flatMap((x) => {
      const rating = STARS[x.starRating ?? ""];
      return rating && x.reviewId ? [{ external_id: x.reviewId, author: x.reviewer?.displayName?.slice(0, 120) || "A customer", rating, body: x.comment?.slice(0, 5000) ?? null, reviewed_at: x.createTime ?? new Date().toISOString(), reply: x.reviewReply?.comment?.slice(0, 4000) ?? null }] : [];
    });
    return { reviews, next_cursor: r.nextPageToken ?? null, auth: changed ? auth : undefined };
  },
  async postReply(input, source, externalId, text) {
    const { auth, changed } = await fresh(input);
    await api<unknown>(auth, `${REVIEWS}/${ref(source.account_ref)}/${ref(source.location_ref)}/reviews/${ref(externalId)}/reply`, { method: "PUT", body: JSON.stringify({ comment: text }) });
    return { auth: changed ? auth : undefined };
  },
};

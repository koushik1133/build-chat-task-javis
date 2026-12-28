import { createHash } from "crypto";

/** Reviews: pure rules (no database). */

export const SOURCE_KINDS = ["google", "simulated", "manual", "csv"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const REVIEW_STATES = ["new", "seen", "archived"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export const REPLY_STATUSES = ["none", "draft", "posting", "posted", "failed"] as const;
export type ReplyStatus = (typeof REPLY_STATUSES)[number];
export const CAMPAIGN_TRIGGERS = ["job.completed", "booking.completed", "order.fulfilled", "invoice.paid"] as const;
export type CampaignTrigger = (typeof CAMPAIGN_TRIGGERS)[number];
export const CAMPAIGN_CHANNELS = ["email", "sms"] as const;
export type CampaignChannel = (typeof CAMPAIGN_CHANNELS)[number];

export const DAY_MS = 86_400_000;

/** Only https links are ever shown to customers. */
export function safeHttpsUrl(v: string | null | undefined): string | null {
  if (!v) return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Reviews without a provider id are the same review when source, author, day, rating and text match. */
export function contentKey(r: { sourceId: string; author: string; rating: number; body: string | null; reviewedAt: string }): string {
  const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  return createHash("sha256").update([r.sourceId, norm(r.author), r.rating, r.reviewedAt.slice(0, 10), norm(r.body ?? "")].join("|")).digest("hex").slice(0, 40);
}

export interface RatingPoint { rating: number; reviewed_at: string }
export interface TrendBucket { month: string; count: number; average: number | null }

export function monthKey(iso: string): string {
  return iso.slice(0, 7);
}

/** One bucket per calendar month (UTC), oldest first, empty months included. */
export function ratingTrend(points: readonly RatingPoint[], months: number, now: Date): TrendBucket[] {
  const buckets = new Map<string, { sum: number; n: number }>();
  const keys: string[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const k = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7);
    keys.push(k);
    buckets.set(k, { sum: 0, n: 0 });
  }
  for (const p of points) {
    const b = buckets.get(monthKey(p.reviewed_at));
    if (!b) continue;
    b.sum += p.rating;
    b.n += 1;
  }
  return keys.map((month) => {
    const b = buckets.get(month) ?? { sum: 0, n: 0 };
    return { month, count: b.n, average: b.n ? Math.round((b.sum / b.n) * 100) / 100 : null };
  });
}

export function average(ratings: readonly number[]): number | null {
  return ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100 : null;
}

/** 1..5 from "4", "4.5", "4/5", "★★★★", "FIVE". Null when it is not a rating. */
export function parseRating(v: string | null | undefined): number | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  const stars = (s.match(/★/g) ?? []).length;
  if (stars > 0) return Math.min(5, stars);
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const w = words[s.toLowerCase()];
  if (w) return w;
  const m = /^(\d+(?:[.,]\d+)?)(?:\s*\/\s*(\d+))?$/.exec(s);
  if (!m) return null;
  let n = Number(m[1].replace(",", "."));
  const of = m[2] ? Number(m[2]) : 5;
  if (of !== 5 && of > 0) n = (n / of) * 5;
  const r = Math.round(n);
  return r >= 1 && r <= 5 ? r : null;
}

export interface CsvReview { author: string; rating: number; body: string | null; reviewed_at: string }
export interface CsvResult { reviews: CsvReview[]; errors: Array<{ row: number; error: string }> }

/** Map parsed CSV rows by header name. Unknown columns are ignored; rows without a rating or date are reported. */
export function csvToReviews(headers: readonly string[], rows: readonly (readonly string[])[], now: Date): CsvResult {
  const find = (re: RegExp) => headers.findIndex((h) => re.test(h.trim().toLowerCase()));
  const iRating = find(/^(rating|stars?|score|note|star rating)$/);
  const iAuthor = find(/^(author|name|reviewer|customer|author name|reviewer name|nom)$/);
  const iBody = find(/^(review|text|comment|body|content|message|review text)$/);
  const iDate = find(/^(date|reviewed at|created at|created_at|reviewed_at|published|time|review date)$/);
  const out: CsvResult = { reviews: [], errors: [] };
  if (iRating < 0) {
    out.errors.push({ row: 1, error: "No rating column was found" });
    return out;
  }
  rows.forEach((r, i) => {
    const rating = parseRating(r[iRating]);
    if (rating === null) {
      out.errors.push({ row: i + 2, error: "The rating is not between 1 and 5" });
      return;
    }
    const rawDate = iDate >= 0 ? (r[iDate] ?? "").trim() : "";
    const d = rawDate ? new Date(rawDate) : now;
    if (Number.isNaN(d.getTime()) || d.getTime() > now.getTime() + DAY_MS) {
      out.errors.push({ row: i + 2, error: "The date could not be read" });
      return;
    }
    out.reviews.push({ author: ((iAuthor >= 0 ? r[iAuthor] : "") ?? "").trim().slice(0, 120) || "A customer", rating, body: ((iBody >= 0 ? r[iBody] : "") ?? "").trim().slice(0, 5000) || null, reviewed_at: d.toISOString() });
  });
  return out;
}

/** Reply used when no language model is available; a person still reads and approves it. */
export function templateReply(r: { rating: number; author: string; body: string | null }, business: string, signature: string | null): string {
  const first = r.author.trim().split(/\s+/)[0] || "there";
  const text =
    r.rating >= 4
      ? `Thank you, ${first}. We are glad you chose ${business} and appreciate you taking the time to say so.`
      : r.rating === 3
        ? `Thank you for the honest feedback, ${first}. We would like to do better next time. Please contact us so we can hear more.`
        : `${first}, we are sorry this was not the experience you expected. Please contact ${business} directly so we can understand what happened and put it right.`;
  return signature ? `${text}\n\n${signature}` : text;
}

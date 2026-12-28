import { randomBytes, randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { sendNow } from "@/lib/notifications/immediate";
import { appOrigin, hashToken } from "@/lib/share-tokens";
import { businessName } from "@/lib/money/quotes";
import { FundError } from "./http";
import { matchOrCreateDonor } from "./donors";
import { progressOf, slugify, type Progress } from "./pure";

/**
 * Peer-to-peer fundraising pages: a supporter creates a page under a campaign with their own goal;
 * gifts made on it attribute to the page. A page goes live only after its owner clicks the emailed
 * link (proves the email address), and the organisation can hide it at any time.
 */

export const PAGE_STATUSES = ["pending", "active", "hidden"] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];
const VERIFY_TTL_MS = 7 * 86_400_000;

interface PageRow {
  id: string;
  user_id: string;
  campaign_id: string;
  slug: string;
  title: string;
  story_md: string | null;
  goal_minor: string | number;
  owner_name: string;
  owner_email: string;
  contact_id: string | null;
  status: string;
  verify_token_hash: string | null;
  verify_expires_at: string | Date | null;
  verified_at: string | Date | null;
  created_at: string | Date;
}
const COLS = "id, user_id, campaign_id, slug, title, story_md, goal_minor, owner_name, owner_email, contact_id, status, verify_token_hash, verify_expires_at, verified_at, created_at";

export interface PageDTO {
  id: string;
  campaign_id: string;
  slug: string;
  title: string;
  story_md: string | null;
  goal_minor: number;
  owner_name: string;
  owner_email: string;
  status: PageStatus;
  verified_at: string | null;
  created_at: string;
  progress: Progress;
}

/** Public shape: never the owner's email. */
export interface PublicPageDTO {
  slug: string;
  title: string;
  story_md: string | null;
  goal_minor: number;
  owner_name: string;
  progress: Progress;
}

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
const toDTO = (r: PageRow, p?: Progress): PageDTO => ({
  id: r.id,
  campaign_id: r.campaign_id,
  slug: r.slug,
  title: r.title,
  story_md: r.story_md,
  goal_minor: Number(r.goal_minor),
  owner_name: r.owner_name,
  owner_email: r.owner_email,
  status: (PAGE_STATUSES as readonly string[]).includes(r.status) ? (r.status as PageStatus) : "pending",
  verified_at: iso(r.verified_at),
  created_at: iso(r.created_at) ?? "",
  progress: p ?? progressOf(0, 0, Number(r.goal_minor), 0, 0),
});
export const toPublicPage = (p: PageDTO): PublicPageDTO => ({ slug: p.slug, title: p.title, story_md: p.story_md, goal_minor: p.goal_minor, owner_name: p.owner_name, progress: p.progress });

export const CreatePageSchema = z
  .object({
    owner: z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().email().max(320) }).strict(),
    title: z.string().trim().min(3).max(120),
    story_md: z.string().trim().max(5000).nullable().optional(),
    goal_minor: z.number().int().min(100).max(10_000_000_000),
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,59}$/).optional(),
  })
  .strict();
export type CreatePageInput = z.infer<typeof CreatePageSchema>;

async function pageProgress(dataId: string, rows: readonly PageRow[], currency: string): Promise<Progress[]> {
  if (rows.length === 0) return [];
  const agg = await query<{ page_id: string; raised: string; gifts: string; donors: string }>(
    `SELECT page_id, COALESCE(SUM(amount_minor), 0) AS raised, COUNT(*) AS gifts, COUNT(DISTINCT contact_id) AS donors FROM fund_donations
      WHERE user_id = $1 AND page_id = ANY($2::text[]) AND status = 'succeeded' AND currency = $3 GROUP BY page_id`,
    [dataId, rows.map((r) => r.id), currency]
  );
  return rows.map((r) => {
    const a = agg.find((x) => x.page_id === r.id);
    return progressOf(Number(a?.raised ?? 0), 0, Number(r.goal_minor), Number(a?.donors ?? 0), Number(a?.gifts ?? 0));
  });
}

async function uniquePageSlug(campaignId: string, base: string): Promise<string> {
  let slug = base.length >= 2 ? base : `${base}-page`;
  for (let i = 2; i < 40; i++) {
    if (!(await queryOne(`SELECT id FROM fund_pages WHERE campaign_id = $1 AND slug = $2`, [campaignId, slug]))) return slug;
    slug = `${base.slice(0, 54)}-${i}`;
  }
  return `${base.slice(0, 40)}-${randomUUID().slice(0, 6)}`;
}

/** Public: create a pending page and email the owner a link that activates it. The link token is never returned. */
export async function createPeerPage(dataId: string, campaign: { id: string; slug: string; title: string; currency: string; allow_peer_pages: boolean }, orgSlug: string, input: CreatePageInput, now: Date = new Date()): Promise<{ slug: string; page: PageDTO | null }> {
  if (!campaign.allow_peer_pages) throw new FundError("peer_pages_disabled", "This campaign does not accept supporter pages", 403);
  const pendingFromEmail = await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM fund_pages WHERE campaign_id = $1 AND lower(owner_email) = $2 AND status = 'pending'`, [campaign.id, input.owner.email]);
  const slug = await uniquePageSlug(campaign.id, input.slug ?? slugify(`${input.owner.name}-${input.title}`).slice(0, 50));
  const token = randomBytes(24).toString("base64url");
  const expires = new Date(now.getTime() + VERIFY_TTL_MS).toISOString();
  // Anyone can type this address, so a full queue is not said out loud (that would tell them it has pages waiting).
  // No fourth page is made; the newest waiting one gets a new link by email and the answer looks like any other.
  if (Number(pendingFromEmail?.n ?? 0) >= 3) {
    const waiting = await queryOne<{ id: string; slug: string; title: string; owner_name: string }>(`SELECT id, slug, title, owner_name FROM fund_pages WHERE user_id = $1 AND campaign_id = $2 AND lower(owner_email) = $3 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`, [dataId, campaign.id, input.owner.email]);
    if (waiting) {
      // The new link replaces the old one only when it was sent.
      if (!(await emailVerifyLink(dataId, campaign, orgSlug, { id: waiting.id, slug: waiting.slug, title: waiting.title, name: waiting.owner_name, email: input.owner.email }, token))) throw emailNotSent();
      await query(`UPDATE fund_pages SET verify_token_hash = $3, verify_expires_at = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, waiting.id, hashToken(token), expires]);
    }
    return { slug, page: null };
  }
  const contact = await matchOrCreateDonor(dataId, { name: input.owner.name, email: input.owner.email });
  const row = await queryOne<PageRow>(
    `INSERT INTO fund_pages (id, user_id, campaign_id, slug, title, story_md, goal_minor, owner_name, owner_email, contact_id, status, verify_token_hash, verify_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', $11, $12) ON CONFLICT (campaign_id, slug) DO NOTHING RETURNING ${COLS}`,
    [randomUUID(), dataId, campaign.id, slug, input.title, input.story_md ?? null, input.goal_minor, input.owner.name, input.owner.email, contact.id, hashToken(token), expires]
  );
  if (!row) throw new FundError("slug_taken", "That page address is taken, try another", 409);
  if (!(await emailVerifyLink(dataId, campaign, orgSlug, { id: row.id, slug, title: input.title, name: input.owner.name, email: input.owner.email }, token))) {
    // Nobody can open this page without the link, so the next try starts afresh.
    await query(`DELETE FROM fund_pages WHERE user_id = $1 AND id = $2 AND status = 'pending'`, [dataId, row.id]);
    throw emailNotSent();
  }
  return { slug: row.slug, page: toDTO(row) };
}

/** The same words whoever the address belongs to and however many pages it has waiting. */
const emailNotSent = () => new FundError("email_unavailable", "We could not send the confirmation email, so your page was not started. Please try again in a few minutes.", 503);

/** Someone is waiting for this on screen, so it goes out now. False when it could not be sent. */
async function emailVerifyLink(dataId: string, campaign: { slug: string; title: string }, orgSlug: string, page: { id: string; slug: string; title: string; name: string; email: string }, token: string): Promise<boolean> {
  const link = `${appOrigin()}/give/${orgSlug}/${campaign.slug}/p/${page.slug}?verify=${token}`;
  const org = await businessName(dataId);
  return sendNow(dataId, {
    channel: "email",
    recipient: page.email,
    subject: `Confirm your fundraising page for ${campaign.title}`,
    body: `Hello ${page.name},\n\nThanks for fundraising for ${campaign.title}. Open this link within 7 days to publish your page "${page.title}":\n${link}\n\nIf you did not ask for this, ignore this email and nothing will be published.\n\n${org}`,
    data: { category: "billing", kind: "fundraising_page_verify", page_id: page.id },
  });
}

/** Public: activate a pending page with its emailed token (single use, expires). */
export async function verifyPeerPage(dataId: string, campaignId: string, slug: string, token: string, now: Date = new Date()): Promise<PageDTO> {
  if (!token || token.length > 100) throw new FundError("invalid_token", "This link is not valid", 400);
  const row = await queryOne<PageRow>(
    `UPDATE fund_pages SET status = 'active', verified_at = $5, verify_token_hash = NULL, updated_at = NOW()
      WHERE user_id = $1 AND campaign_id = $2 AND slug = $3 AND status = 'pending' AND verify_token_hash = $4 AND verify_expires_at > $5 RETURNING ${COLS}`,
    [dataId, campaignId, slug, hashToken(token), now.toISOString()]
  );
  if (!row) throw new FundError("invalid_token", "This link is not valid or has expired", 400);
  return toDTO(row);
}

export async function getPageBySlug(dataId: string, campaignId: string, slug: string, currency: string): Promise<PageDTO | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) return null;
  const r = await queryOne<PageRow>(`SELECT ${COLS} FROM fund_pages WHERE user_id = $1 AND campaign_id = $2 AND slug = $3`, [dataId, campaignId, slug]);
  if (!r) return null;
  const [p] = await pageProgress(dataId, [r], currency);
  return toDTO(r, p);
}

/** Active pages ranked by amount raised (ties: most gifts, then oldest). */
export async function leaderboard(dataId: string, campaignId: string, currency: string, limit = 10): Promise<PageDTO[]> {
  const rows = await query<PageRow>(`SELECT ${COLS} FROM fund_pages WHERE user_id = $1 AND campaign_id = $2 AND status = 'active' ORDER BY created_at ASC LIMIT 500`, [dataId, campaignId]);
  const progress = await pageProgress(dataId, rows, currency);
  return rows
    .map((r, i) => toDTO(r, progress[i]))
    .sort((a, b) => b.progress.raised_minor - a.progress.raised_minor || b.progress.gifts - a.progress.gifts || a.created_at.localeCompare(b.created_at))
    .slice(0, Math.min(Math.max(limit, 1), 50));
}

export async function listPages(dataId: string, campaignId: string, currency: string): Promise<PageDTO[]> {
  const rows = await query<PageRow>(`SELECT ${COLS} FROM fund_pages WHERE user_id = $1 AND campaign_id = $2 ORDER BY created_at DESC LIMIT 500`, [dataId, campaignId]);
  const progress = await pageProgress(dataId, rows, currency);
  return rows.map((r, i) => toDTO(r, progress[i]));
}

/** Staff moderation: hide or re-show a page. */
export async function setPageStatus(dataId: string, id: string, status: "active" | "hidden"): Promise<PageDTO> {
  const r = await queryOne<PageRow>(`UPDATE fund_pages SET status = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'pending' RETURNING ${COLS}`, [id, dataId, status]);
  if (!r) throw new FundError("not_found", "Page not found or not yet confirmed", 404);
  return toDTO(r);
}

/** Page id for a donation (must be active and belong to the campaign). */
export async function activePageId(dataId: string, campaignId: string, slug: string | null | undefined): Promise<string | null> {
  if (!slug) return null;
  const r = await queryOne<{ id: string }>(`SELECT id FROM fund_pages WHERE user_id = $1 AND campaign_id = $2 AND slug = $3 AND status = 'active'`, [dataId, campaignId, slug]);
  if (!r) throw new FundError("page_unavailable", "That fundraising page is not available", 404);
  return r.id;
}

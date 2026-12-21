import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { likeContains } from "@/lib/like";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { tableExists } from "@/lib/table-exists";
import { DONOR_SEGMENTS, rfmSegment, type DonorSegment } from "./pure";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";

/** Donor identity (CRM contacts) and per-donor giving rollups with RFM segments. */

/**
 * Find a contact by email or create one tagged "donor". An existing contact is reused but never
 * updated from public input: an unverified email address proves nothing about who typed it.
 */
export async function matchOrCreateDonor(dataId: string, c: { name: string; email: string | null; phone?: string | null }): Promise<{ id: string; created: boolean }> {
  const email = c.email?.trim().toLowerCase() || null;
  if (email) {
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`,
      [dataId, email]
    );
    if (existing) return { id: existing.id, created: false };
  }
  const id = randomUUID();
  await query(
    `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact)
     VALUES ($1, $2, 'general', $3, $4, $5, '["donor"]', 'customer', NULL, NOW())`,
    [id, dataId, c.name.trim().slice(0, 200) || "Donor", email, c.phone?.trim() || null]
  );
  void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "fundraising" } });
  return { id, created: true };
}

export interface DonorDTO {
  contact_id: string;
  name: string | null;
  email: string | null;
  currency: string;
  lifetime_minor: number;
  legacy_minor: number;
  gift_count: number;
  gifts_12m: number;
  largest_minor: number;
  first_gift_at: string | null;
  last_gift_at: string | null;
  recurring_active: boolean;
  segment: DonorSegment;
  rfm: { r: number; f: number; m: number } | null;
  updated_at: string;
  /** Keyset cursor fields. */
  created_at: string;
  id: string;
}

interface DonorRow {
  contact_id: string;
  full_name: string | null;
  email: string | null;
  currency: string;
  lifetime_minor: string | number;
  legacy_minor: string | number;
  gift_count: number;
  gifts_12m: number;
  largest_minor: string | number;
  first_gift_at: string | Date | null;
  last_gift_at: string | Date | null;
  recurring_active: boolean;
  segment: string;
  rfm: string | null;
  updated_at: string | Date;
}

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);

function toDonor(r: DonorRow): DonorDTO {
  let rfm: DonorDTO["rfm"] = null;
  try {
    const v = r.rfm ? (JSON.parse(r.rfm) as { r?: number; f?: number; m?: number }) : null;
    if (v && typeof v.r === "number") rfm = { r: v.r, f: Number(v.f), m: Number(v.m) };
  } catch {
    rfm = null;
  }
  const updated = iso(r.updated_at) ?? "";
  return {
    contact_id: r.contact_id,
    name: r.full_name,
    email: r.email,
    currency: r.currency,
    lifetime_minor: Number(r.lifetime_minor),
    legacy_minor: Number(r.legacy_minor),
    gift_count: Number(r.gift_count),
    gifts_12m: Number(r.gifts_12m),
    largest_minor: Number(r.largest_minor),
    first_gift_at: iso(r.first_gift_at),
    last_gift_at: iso(r.last_gift_at),
    recurring_active: Boolean(r.recurring_active),
    segment: (DONOR_SEGMENTS as readonly string[]).includes(r.segment) ? (r.segment as DonorSegment) : "new",
    rfm,
    updated_at: updated,
    created_at: updated,
    id: r.contact_id,
  };
}

const DONOR_SELECT = `d.contact_id, c.full_name, c.email, d.currency, d.lifetime_minor, d.legacy_minor, d.gift_count, d.gifts_12m, d.largest_minor, d.first_gift_at, d.last_gift_at,
  d.recurring_active, d.segment, d.rfm, d.updated_at FROM fund_donors d LEFT JOIN crm_contacts c ON c.id = d.contact_id AND c.user_id = d.user_id`;

/**
 * Recompute one donor's rollup from their succeeded gifts (in their most-used currency) plus legacy giving.
 * Idempotent: always derived from source rows, so concurrent calls converge.
 */
export async function refreshDonor(dataId: string, contactId: string, now: Date = new Date()): Promise<DonorDTO | null> {
  const [agg, recurring, existing] = await Promise.all([
    queryOne<{ currency: string; total: string; n: string; n12: string; largest: string; first_at: string | Date | null; last_at: string | Date | null }>(
      `SELECT currency, COALESCE(SUM(amount_minor), 0) AS total, COUNT(*) AS n,
              SUM(CASE WHEN received_at >= $3 THEN 1 ELSE 0 END) AS n12, COALESCE(MAX(amount_minor), 0) AS largest, MIN(received_at) AS first_at, MAX(received_at) AS last_at
         FROM fund_donations WHERE user_id = $1 AND contact_id = $2 AND status = 'succeeded'
        GROUP BY currency ORDER BY COUNT(*) DESC, currency ASC LIMIT 1`,
      [dataId, contactId, new Date(now.getTime() - 365 * 86_400_000).toISOString()]
    ),
    queryOne<{ id: string }>(`SELECT id FROM fund_recurring_gifts WHERE user_id = $1 AND contact_id = $2 AND status IN ('active', 'past_due') LIMIT 1`, [dataId, contactId]),
    queryOne<{ legacy_minor: string; legacy_last_at: string | Date | null; currency: string }>(`SELECT legacy_minor, legacy_last_at, currency FROM fund_donors WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]),
  ]);
  const legacy = Number(existing?.legacy_minor ?? 0);
  if (!agg && legacy === 0 && !existing) return null;
  const lastCandidates = [agg?.last_at, existing?.legacy_last_at].filter((x): x is string | Date => Boolean(x)).map((x) => new Date(x).getTime());
  const firstCandidates = [agg?.first_at, existing?.legacy_last_at].filter((x): x is string | Date => Boolean(x)).map((x) => new Date(x).getTime());
  const stats = {
    lifetime_minor: Number(agg?.total ?? 0) + legacy,
    gift_count: Number(agg?.n ?? 0) + (legacy > 0 ? 1 : 0),
    gifts_12m: Number(agg?.n12 ?? 0),
    largest_minor: Number(agg?.largest ?? 0),
    first_gift_at: firstCandidates.length ? new Date(Math.min(...firstCandidates)).toISOString() : null,
    last_gift_at: lastCandidates.length ? new Date(Math.max(...lastCandidates)).toISOString() : null,
    recurring_active: Boolean(recurring),
  };
  const rfm = rfmSegment(stats, now);
  await query(
    `INSERT INTO fund_donors (user_id, contact_id, currency, lifetime_minor, legacy_minor, gift_count, gifts_12m, largest_minor, first_gift_at, last_gift_at, recurring_active, segment, rfm, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
     ON CONFLICT (user_id, contact_id) DO UPDATE SET currency = EXCLUDED.currency, lifetime_minor = EXCLUDED.lifetime_minor, gift_count = EXCLUDED.gift_count,
       gifts_12m = EXCLUDED.gifts_12m, largest_minor = EXCLUDED.largest_minor, first_gift_at = EXCLUDED.first_gift_at, last_gift_at = EXCLUDED.last_gift_at,
       recurring_active = EXCLUDED.recurring_active, segment = EXCLUDED.segment, rfm = EXCLUDED.rfm, updated_at = NOW()`,
    [dataId, contactId, agg?.currency ?? existing?.currency ?? (await getWorkspaceCurrency(dataId)), stats.lifetime_minor, legacy, stats.gift_count, stats.gifts_12m, stats.largest_minor, stats.first_gift_at, stats.last_gift_at, stats.recurring_active, rfm.segment, JSON.stringify({ r: rfm.r, f: rfm.f, m: rfm.m })]
  );
  return getDonor(dataId, contactId);
}

export async function getDonor(dataId: string, contactId: string): Promise<DonorDTO | null> {
  const r = await queryOne<DonorRow>(`SELECT ${DONOR_SELECT} WHERE d.user_id = $1 AND d.contact_id = $2`, [dataId, contactId]);
  return r ? toDonor(r) : null;
}

export interface ListDonorsOpts {
  segment?: DonorSegment | null;
  q?: string | null;
  /** Keyset on (updated_at, contact_id) descending. */
  cursor?: Cursor | null;
  limit?: number;
}

export async function listDonors(dataId: string, opts: ListDonorsOpts = {}): Promise<DonorDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${DONOR_SELECT} WHERE d.user_id = $1`;
  if (opts.segment) {
    params.push(opts.segment);
    sql += ` AND d.segment = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim().toLowerCase().slice(0, 100)));
    sql += ` AND (lower(c.full_name) LIKE $${params.length} OR lower(c.email) LIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "d.", col: "updated_at", id: "contact_id" });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  sql += ` ORDER BY ${keysetOrder("d.", "updated_at", "contact_id")} LIMIT $${params.length}`;
  return (await query<DonorRow>(sql, params)).map(toDonor);
}

export async function segmentCounts(dataId: string): Promise<Record<string, number>> {
  const rows = await query<{ segment: string; n: string }>(`SELECT segment, COUNT(*) AS n FROM fund_donors WHERE user_id = $1 GROUP BY segment`, [dataId]);
  return Object.fromEntries(rows.map((r) => [r.segment, Number(r.n)]));
}

/** Refresh every donor (bounded): RFM recency drifts with time even without new gifts. */
export async function refreshAllDonors(dataId: string, limit = 500): Promise<number> {
  const rows = await query<{ contact_id: string }>(`SELECT contact_id FROM fund_donors WHERE user_id = $1 ORDER BY updated_at ASC LIMIT $2`, [dataId, Math.min(limit, 1000)]);
  for (const r of rows) await refreshDonor(dataId, r.contact_id);
  return rows.length;
}

/**
 * Bring donors from the Non-profit records pack (nonprofit_donors) into fundraising: one contact per
 * donor (matched by email) and their recorded total as legacy giving. Re-running replaces, never adds.
 */
export async function importLegacyDonors(dataId: string, limit = 1000): Promise<{ scanned: number; imported: number }> {
  if (!(await tableExists("nonprofit_donors"))) return { scanned: 0, imported: 0 };
  const rows = await query<{ id: string; full_name: string; email: string | null; phone: string | null; total_donated: string | null; last_donation: string | Date | null }>(
    `SELECT id, full_name, email, phone, total_donated, last_donation FROM nonprofit_donors WHERE user_id = $1 ORDER BY created_at ASC LIMIT $2`,
    [dataId, Math.min(Math.max(limit, 1), 1000)]
  );
  let imported = 0;
  for (const r of rows) {
    const legacy = Math.max(0, Math.round(Number(r.total_donated ?? 0) * 100));
    const contact = await matchOrCreateDonor(dataId, { name: r.full_name, email: r.email, phone: r.phone });
    await query(
      `INSERT INTO fund_donors (user_id, contact_id, currency, legacy_minor, legacy_last_at, updated_at) VALUES ($1, $2, $5, $3, $4, NOW())
       ON CONFLICT (user_id, contact_id) DO UPDATE SET legacy_minor = EXCLUDED.legacy_minor, legacy_last_at = EXCLUDED.legacy_last_at, updated_at = NOW()`,
      [dataId, contact.id, legacy, r.last_donation ? new Date(r.last_donation).toISOString() : null, await getWorkspaceCurrency(dataId)]
    );
    await refreshDonor(dataId, contact.id);
    imported++;
  }
  return { scanned: rows.length, imported };
}

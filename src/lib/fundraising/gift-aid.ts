import { createHash, randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { FundError } from "./http";
import { giftAidCsv, giftAidEligibility, giftAidValue, type GiftAidReason, type GiftAidRow } from "./pure";
import { getFundSettings } from "./settings";
import { DONATION_COLS, type DonationRow } from "./store";

/**
 * UK Gift Aid: eligibility per gift, claim batches and the HMRC donations-schedule CSV. A gift joins at
 * most one claim (conditional UPDATE on `gift_aid_claim_id IS NULL`), so two people preparing claims at
 * once can never claim the same gift twice.
 */

export interface ClaimDTO {
  id: string;
  period_start: string | null;
  period_end: string | null;
  donation_count: number;
  total_minor: number;
  claim_value_minor: number;
  status: "draft" | "submitted";
  csv_hash: string | null;
  submitted_at: string | null;
  created_at: string;
}
interface ClaimRow {
  id: string;
  period_start: string | Date | null;
  period_end: string | Date | null;
  donation_count: number;
  total_minor: string | number;
  claim_value_minor: string | number;
  status: string;
  csv_hash: string | null;
  submitted_at: string | Date | null;
  created_at: string | Date;
}
const COLS = "id, period_start, period_end, donation_count, total_minor, claim_value_minor, status, csv_hash, submitted_at, created_at";
const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
const toClaim = (r: ClaimRow): ClaimDTO => ({
  id: r.id,
  period_start: iso(r.period_start),
  period_end: iso(r.period_end),
  donation_count: Number(r.donation_count),
  total_minor: Number(r.total_minor),
  claim_value_minor: Number(r.claim_value_minor),
  status: r.status === "submitted" ? "submitted" : "draft",
  csv_hash: r.csv_hash,
  submitted_at: iso(r.submitted_at),
  created_at: iso(r.created_at) ?? "",
});

/** Gift amount for Gift Aid: what the donor paid (including any fee they chose to cover). */
const giftOf = (d: DonationRow) => ({ ...d, amount_minor: Number(d.total_minor) });

async function declaredUnclaimed(dataId: string, limit: number): Promise<DonationRow[]> {
  return query<DonationRow>(
    `SELECT ${DONATION_COLS} FROM fund_donations WHERE user_id = $1 AND gift_aid = TRUE AND gift_aid_claim_id IS NULL AND status = 'succeeded' ORDER BY received_at ASC LIMIT $2`,
    [dataId, Math.min(Math.max(limit, 1), 1000)]
  );
}

export interface GiftAidSummary {
  enabled: boolean;
  eligible_count: number;
  eligible_total_minor: number;
  claimable_minor: number;
  ineligible: Array<{ donation_id: string; donor_name: string | null; reason: GiftAidReason }>;
  claims: ClaimDTO[];
}

export async function giftAidSummary(dataId: string): Promise<GiftAidSummary> {
  const [settings, rows, claims] = await Promise.all([getFundSettings(dataId), declaredUnclaimed(dataId, 1000), query<ClaimRow>(`SELECT ${COLS} FROM fund_gift_aid_claims WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [dataId])]);
  let count = 0;
  let total = 0;
  const ineligible: GiftAidSummary["ineligible"] = [];
  for (const d of rows) {
    const reason = giftAidEligibility(giftOf(d), settings.gift_aid_enabled);
    if (reason === "ok") {
      count++;
      total += Number(d.total_minor);
    } else if (ineligible.length < 50) ineligible.push({ donation_id: d.id, donor_name: d.donor_name, reason });
  }
  return { enabled: settings.gift_aid_enabled, eligible_count: count, eligible_total_minor: total, claimable_minor: giftAidValue(total), ineligible, claims: claims.map(toClaim) };
}

function rowsFor(ds: readonly DonationRow[]): GiftAidRow[] {
  return ds.map((d) => ({
    title: d.gift_aid_title,
    first_name: d.gift_aid_first_name ?? "",
    last_name: d.gift_aid_last_name ?? "",
    house: d.gift_aid_house ?? "",
    postcode: d.gift_aid_postcode ?? "",
    date: d.received_at ?? d.created_at,
    amount_minor: Number(d.total_minor),
  }));
}

/** Batch every eligible, unclaimed gift (up to 1000) into a new draft claim. */
export async function createGiftAidClaim(dataId: string, actor: string | null): Promise<{ claim: ClaimDTO; csv: string }> {
  const settings = await getFundSettings(dataId);
  if (!settings.gift_aid_enabled) throw new FundError("gift_aid_disabled", "Turn on Gift Aid in fundraising settings first", 409);
  const candidates = (await declaredUnclaimed(dataId, 1000)).filter((d) => giftAidEligibility(giftOf(d), true) === "ok");
  if (candidates.length === 0) throw new FundError("nothing_to_claim", "No eligible gifts to claim", 409);
  const claimId = randomUUID();
  const claimed = await query<DonationRow>(
    `UPDATE fund_donations SET gift_aid_claim_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = ANY($2::text[]) AND gift_aid_claim_id IS NULL AND status = 'succeeded' RETURNING ${DONATION_COLS}`,
    [dataId, candidates.map((d) => d.id), claimId]
  );
  if (claimed.length === 0) throw new FundError("nothing_to_claim", "These gifts were just claimed by someone else", 409);
  claimed.sort((a, b) => new Date(a.received_at ?? a.created_at).getTime() - new Date(b.received_at ?? b.created_at).getTime());
  const csv = giftAidCsv(rowsFor(claimed));
  const total = claimed.reduce((a, d) => a + Number(d.total_minor), 0);
  const dates = claimed.map((d) => new Date(d.received_at ?? d.created_at).getTime());
  const row = await queryOne<ClaimRow>(
    `INSERT INTO fund_gift_aid_claims (id, user_id, period_start, period_end, donation_count, total_minor, claim_value_minor, status, csv_hash, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9) RETURNING ${COLS}`,
    [claimId, dataId, new Date(Math.min(...dates)).toISOString(), new Date(Math.max(...dates)).toISOString(), claimed.length, total, giftAidValue(total), createHash("sha256").update(csv).digest("hex"), actor]
  );
  if (!row) throw new Error("claim insert returned no row");
  return { claim: toClaim(row), csv };
}

export async function claimCsv(dataId: string, claimId: string): Promise<{ claim: ClaimDTO; csv: string }> {
  const c = await queryOne<ClaimRow>(`SELECT ${COLS} FROM fund_gift_aid_claims WHERE id = $1 AND user_id = $2`, [claimId, dataId]);
  if (!c) throw new FundError("not_found", "Claim not found", 404);
  const ds = await query<DonationRow>(`SELECT ${DONATION_COLS} FROM fund_donations WHERE user_id = $1 AND gift_aid_claim_id = $2 ORDER BY received_at ASC, id ASC LIMIT 1000`, [dataId, claimId]);
  return { claim: toClaim(c), csv: giftAidCsv(rowsFor(ds)) };
}

export async function markClaimSubmitted(dataId: string, claimId: string): Promise<ClaimDTO> {
  const r = await queryOne<ClaimRow>(`UPDATE fund_gift_aid_claims SET status = 'submitted', submitted_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft' RETURNING ${COLS}`, [claimId, dataId]);
  if (!r) throw new FundError("not_draft", "Claim not found or already submitted", 409);
  return toClaim(r);
}

/** Undo a draft claim: its gifts become claimable again. */
export async function discardClaim(dataId: string, claimId: string): Promise<void> {
  const r = await query(`DELETE FROM fund_gift_aid_claims WHERE id = $1 AND user_id = $2 AND status = 'draft' RETURNING id`, [claimId, dataId]);
  if (r.length === 0) throw new FundError("not_draft", "Only draft claims can be discarded", 409);
  await query(`UPDATE fund_donations SET gift_aid_claim_id = NULL, updated_at = NOW() WHERE user_id = $1 AND gift_aid_claim_id = $2`, [dataId, claimId]);
}

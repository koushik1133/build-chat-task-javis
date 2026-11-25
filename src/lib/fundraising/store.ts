import { storedMinor } from "@/lib/money/minor";
import { query, queryOne } from "@/lib/dsql";
import { likeContains } from "@/lib/like";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { DONATION_METHODS, DONATION_STATUSES, TRIBUTE_KINDS, type DonationMethod, type DonationStatus, type TributeKind } from "./pure";

/** Donation rows, DTOs and read queries (no side effects). */

export interface DonationRow {
  amount_scale?: number | null;
  id: string;
  user_id: string;
  campaign_id: string | null;
  fund_id: string | null;
  page_id: string | null;
  pledge_id: string | null;
  recurring_gift_id: string | null;
  contact_id: string | null;
  donor_name: string | null;
  donor_email: string | null;
  amount_minor: string | number;
  fee_minor: string | number;
  fee_covered: boolean;
  total_minor: string | number;
  net_minor: string | number;
  currency: string;
  method: string;
  provider: string | null;
  provider_ref: string | null;
  /** Workspace payment account that took it. */
  payment_account_id: string | null;
  status: string;
  source: string;
  anonymous: boolean;
  message: string | null;
  tribute_kind: string | null;
  tribute_name: string | null;
  tribute_notify_email: string | null;
  tribute_message: string | null;
  tribute_notified_at: string | Date | null;
  gift_aid: boolean;
  gift_aid_title: string | null;
  gift_aid_first_name: string | null;
  gift_aid_last_name: string | null;
  gift_aid_house: string | null;
  gift_aid_address: string | null;
  gift_aid_postcode: string | null;
  gift_aid_declared_at: string | Date | null;
  gift_aid_claim_id: string | null;
  donor_tax_id: string | null;
  idempotency_key: string;
  attempt: number;
  error: string | null;
  received_at: string | Date | null;
  refunded_at: string | Date | null;
  refund_ref: string | null;
  finalized_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export const DONATION_COLS =
  "id, user_id, campaign_id, fund_id, page_id, pledge_id, recurring_gift_id, contact_id, donor_name, donor_email, amount_minor, fee_minor, fee_covered, total_minor, net_minor, currency, method, provider, provider_ref, payment_account_id, status, source, anonymous, message, tribute_kind, tribute_name, tribute_notify_email, tribute_message, tribute_notified_at, gift_aid, gift_aid_title, gift_aid_first_name, gift_aid_last_name, gift_aid_house, gift_aid_address, gift_aid_postcode, gift_aid_declared_at, gift_aid_claim_id, donor_tax_id, idempotency_key, attempt, error, received_at, refunded_at, refund_ref, finalized_at, amount_scale, created_at, updated_at";

export interface DonationDTO {
  id: string;
  campaign_id: string | null;
  campaign_title: string | null;
  fund_id: string | null;
  fund_name: string | null;
  page_id: string | null;
  pledge_id: string | null;
  recurring_gift_id: string | null;
  contact_id: string | null;
  donor_name: string | null;
  donor_email: string | null;
  amount_minor: number;
  fee_minor: number;
  fee_covered: boolean;
  total_minor: number;
  net_minor: number;
  currency: string;
  method: DonationMethod;
  provider: string | null;
  provider_ref: string | null;
  status: DonationStatus;
  source: string;
  anonymous: boolean;
  message: string | null;
  tribute: { kind: TributeKind; name: string; notify_email: string | null; message: string | null; notified_at: string | null } | null;
  gift_aid: boolean;
  gift_aid_claim_id: string | null;
  error: string | null;
  received_at: string | null;
  refunded_at: string | null;
  created_at: string;
  updated_at: string;
}

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);

/** Only gifts staff typed in were ever stored as hundredths; online gifts always used real minor units. */
const giftMinor = (v: string | number, r: Pick<DonationRow, "currency" | "source" | "amount_scale">): number => (r.source === "staff" ? storedMinor(Number(v), r.currency, r.amount_scale) : Number(v));

export function toDonationDTO(r: DonationRow & { campaign_title?: string | null; fund_name?: string | null }): DonationDTO {
  const tk = (TRIBUTE_KINDS as readonly string[]).includes(r.tribute_kind ?? "") ? (r.tribute_kind as TributeKind) : null;
  return {
    id: r.id,
    campaign_id: r.campaign_id,
    campaign_title: r.campaign_title ?? null,
    fund_id: r.fund_id,
    fund_name: r.fund_name ?? null,
    page_id: r.page_id,
    pledge_id: r.pledge_id,
    recurring_gift_id: r.recurring_gift_id,
    contact_id: r.contact_id,
    donor_name: r.donor_name,
    donor_email: r.donor_email,
    amount_minor: giftMinor(r.amount_minor, r),
    fee_minor: giftMinor(r.fee_minor, r),
    fee_covered: Boolean(r.fee_covered),
    total_minor: giftMinor(r.total_minor, r),
    net_minor: giftMinor(r.net_minor, r),
    currency: r.currency,
    method: (DONATION_METHODS as readonly string[]).includes(r.method) ? (r.method as DonationMethod) : "other",
    provider: r.provider,
    provider_ref: r.provider_ref,
    status: (DONATION_STATUSES as readonly string[]).includes(r.status) ? (r.status as DonationStatus) : "pending",
    source: r.source,
    anonymous: Boolean(r.anonymous),
    message: r.message,
    tribute: tk && r.tribute_name ? { kind: tk, name: r.tribute_name, notify_email: r.tribute_notify_email, message: r.tribute_message, notified_at: iso(r.tribute_notified_at) } : null,
    gift_aid: Boolean(r.gift_aid),
    gift_aid_claim_id: r.gift_aid_claim_id,
    error: r.error,
    received_at: iso(r.received_at),
    refunded_at: iso(r.refunded_at),
    created_at: iso(r.created_at) ?? "",
    updated_at: iso(r.updated_at) ?? "",
  };
}

const prefixed = DONATION_COLS.split(", ")
  .map((c) => `d.${c}`)
  .join(", ");
const JOIN = `SELECT ${prefixed}, c.title AS campaign_title, f.name AS fund_name FROM fund_donations d
  LEFT JOIN fund_campaigns c ON c.id = d.campaign_id AND c.user_id = d.user_id
  LEFT JOIN fund_designations f ON f.id = d.fund_id AND f.user_id = d.user_id`;

export async function getDonationRow(dataId: string, id: string): Promise<DonationRow | null> {
  return queryOne<DonationRow>(`SELECT ${DONATION_COLS} FROM fund_donations WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

export async function getDonation(dataId: string, id: string): Promise<DonationDTO | null> {
  const r = await queryOne<DonationRow & { campaign_title: string | null; fund_name: string | null }>(`${JOIN} WHERE d.id = $1 AND d.user_id = $2`, [id, dataId]);
  return r ? toDonationDTO(r) : null;
}

export interface ListDonationsOpts {
  status?: DonationStatus | null;
  campaignId?: string | null;
  fundId?: string | null;
  contactId?: string | null;
  pageId?: string | null;
  method?: DonationMethod | null;
  recurring?: boolean | null;
  from?: string | null;
  to?: string | null;
  q?: string | null;
  cursor?: Cursor | null;
  limit?: number;
}

export async function listDonations(dataId: string, opts: ListDonationsOpts = {}): Promise<DonationDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${JOIN} WHERE d.user_id = $1`;
  const eq = (col: string, v: unknown) => {
    if (v === null || v === undefined || v === "") return;
    params.push(v);
    sql += ` AND ${col} = $${params.length}`;
  };
  eq("d.status", opts.status);
  eq("d.campaign_id", opts.campaignId);
  eq("d.fund_id", opts.fundId);
  eq("d.contact_id", opts.contactId);
  eq("d.page_id", opts.pageId);
  eq("d.method", opts.method);
  if (opts.recurring === true) sql += ` AND d.recurring_gift_id IS NOT NULL`;
  if (opts.recurring === false) sql += ` AND d.recurring_gift_id IS NULL`;
  if (opts.from) {
    params.push(opts.from);
    sql += ` AND d.created_at >= $${params.length}`;
  }
  if (opts.to) {
    params.push(opts.to);
    sql += ` AND d.created_at < $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim().toLowerCase().slice(0, 100)));
    sql += ` AND (lower(d.donor_name) LIKE $${params.length} OR lower(d.donor_email) LIKE $${params.length})`;
  }
  sql += keysetClause(opts.cursor, params, { alias: "d." });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  sql += ` ORDER BY ${keysetOrder("d.")} LIMIT $${params.length}`;
  return (await query<DonationRow & { campaign_title: string | null; fund_name: string | null }>(sql, params)).map(toDonationDTO);
}

/** Totals for the dashboard header (succeeded gifts, by currency). */
export async function donationTotals(dataId: string, sinceIso?: string | null): Promise<Array<{ currency: string; total_minor: number; net_minor: number; gifts: number }>> {
  const params: unknown[] = [dataId];
  let sql = `SELECT currency, COALESCE(SUM(total_minor), 0) AS total, COALESCE(SUM(net_minor), 0) AS net, COUNT(*) AS n FROM fund_donations WHERE user_id = $1 AND status = 'succeeded'`;
  if (sinceIso) {
    params.push(sinceIso);
    sql += ` AND received_at >= $2`;
  }
  sql += ` GROUP BY currency ORDER BY COUNT(*) DESC LIMIT 10`;
  const rows = await query<{ currency: string; total: string; net: string; n: string }>(sql, params);
  return rows.map((r) => ({ currency: r.currency, total_minor: Number(r.total), net_minor: Number(r.net), gifts: Number(r.n) }));
}

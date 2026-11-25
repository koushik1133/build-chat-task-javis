import { z } from "zod";
import { CAMPAIGN_STATUSES, DONATION_METHODS, DONATION_STATUSES, DONOR_SEGMENTS, RECURRING_INTERVALS, TRIBUTE_KINDS } from "@/lib/fundraising/pure";
import { SearchListQuery } from "./schemas";

/** /api/v1 schemas for fundraising (Phase 13 lane D). Response shapes document the lib DTOs. */

const Id = z.string().min(1).max(100);
const Money = z.number().int().describe("Minor units (cents)");
const Currency = z.string().length(3);
const When = z.string().min(1).max(40).describe("ISO-8601 timestamp");

const Progress = z.object({
  raised_minor: Money,
  matched_minor: Money,
  total_minor: Money,
  goal_minor: Money,
  donors: z.number().int(),
  gifts: z.number().int(),
  pct: z.number().int().nullable(),
});

export const Campaign = z.object({
  id: Id,
  slug: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  story_md: z.string().nullable(),
  cover_url: z.string().nullable(),
  goal_minor: Money,
  currency: Currency,
  starts_at: When.nullable(),
  ends_at: When.nullable(),
  status: z.enum(CAMPAIGN_STATUSES),
  suggested_amounts: z.array(Money),
  allow_custom: z.boolean(),
  min_amount_minor: Money,
  recurring_options: z.array(z.enum(RECURRING_INTERVALS)),
  allow_cover_fees: z.boolean(),
  allow_tribute: z.boolean(),
  allow_peer_pages: z.boolean(),
  fund_ids: z.array(z.string()),
  default_fund_id: z.string().nullable(),
  goal_reached_at: When.nullable(),
  progress: Progress,
  created_at: When,
  updated_at: When,
});
export const CampaignListQuery = SearchListQuery.extend({ status: z.enum(CAMPAIGN_STATUSES).optional() });

export const Donation = z.object({
  id: Id,
  campaign_id: z.string().nullable(),
  campaign_title: z.string().nullable(),
  fund_id: z.string().nullable(),
  fund_name: z.string().nullable(),
  page_id: z.string().nullable(),
  pledge_id: z.string().nullable(),
  recurring_gift_id: z.string().nullable(),
  contact_id: z.string().nullable(),
  donor_name: z.string().nullable(),
  donor_email: z.string().nullable(),
  amount_minor: Money.describe("The gift the donor chose"),
  fee_minor: Money.describe("Estimated processing fee"),
  fee_covered: z.boolean(),
  total_minor: Money.describe("Charged to the donor"),
  net_minor: Money.describe("Kept by the organisation"),
  currency: Currency,
  method: z.enum(DONATION_METHODS),
  status: z.enum(DONATION_STATUSES),
  source: z.string(),
  anonymous: z.boolean(),
  message: z.string().nullable(),
  tribute: z.object({ kind: z.enum(TRIBUTE_KINDS), name: z.string(), notify_email: z.string().nullable(), message: z.string().nullable(), notified_at: When.nullable() }).nullable(),
  gift_aid: z.boolean(),
  gift_aid_claim_id: z.string().nullable(),
  received_at: When.nullable(),
  refunded_at: When.nullable(),
  created_at: When,
  updated_at: When,
});
export const DonationListQuery = SearchListQuery.extend({
  status: z.enum(DONATION_STATUSES).optional(),
  campaign_id: Id.optional(),
  fund_id: Id.optional(),
  contact_id: Id.optional(),
  method: z.enum(DONATION_METHODS).optional(),
});

export const Donor = z.object({
  contact_id: Id,
  name: z.string().nullable(),
  email: z.string().nullable(),
  currency: Currency,
  lifetime_minor: Money,
  legacy_minor: Money,
  gift_count: z.number().int(),
  gifts_12m: z.number().int(),
  largest_minor: Money,
  first_gift_at: When.nullable(),
  last_gift_at: When.nullable(),
  recurring_active: z.boolean(),
  segment: z.enum(DONOR_SEGMENTS),
  rfm: z.object({ r: z.number().int(), f: z.number().int(), m: z.number().int() }).nullable(),
  updated_at: When,
});
export const DonorListQuery = SearchListQuery.extend({ segment: z.enum(DONOR_SEGMENTS).optional() });
export const DonorParams = z.object({ id: Id.describe("The donor's contact id") });

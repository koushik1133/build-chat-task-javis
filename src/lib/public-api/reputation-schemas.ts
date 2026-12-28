import { z } from "zod";
import { DEPOSIT_STATUSES, INSTALMENT_STATUSES, INTERVAL_UNITS, PLAN_STATUSES } from "@/lib/payment-plans/pure";
import { ListQuery, SearchListQuery } from "./schemas";

/** /api/v1 schemas for reviews, deposits and payment plans (Phase 14). Response shapes document the lib DTOs. */

const Id = z.string().min(1).max(100);
const Money = z.number().int().describe("Minor units (cents)");
const Currency = z.string().length(3);
const When = z.string().min(1).max(40).describe("ISO-8601 timestamp");
const REVIEW_STATES = ["new", "seen", "archived"] as const;

export const Review = z.object({
  id: Id,
  source_id: Id,
  source_kind: z.string(),
  source_name: z.string().nullable(),
  author_name: z.string(),
  rating: z.number().int(),
  body: z.string().nullable(),
  reviewed_at: When,
  state: z.enum(REVIEW_STATES),
  reply_status: z.string(),
  reply_draft: z.string().nullable(),
  reply_text: z.string().nullable(),
  reply_by_ai: z.boolean(),
  reply_posted_at: When.nullable(),
  reply_error: z.string().nullable(),
  ticket_id: z.string().nullable(),
  show_on_wall: z.boolean(),
  created_at: When,
});
export const ReviewListQuery = SearchListQuery.extend({ state: z.enum(REVIEW_STATES).optional(), rating: z.coerce.number().int().min(1).max(5).optional() });

export const Deposit = z.object({
  id: Id,
  contact_id: z.string().nullable(),
  contact_name: z.string().nullable(),
  contact_email: z.string().nullable(),
  source_kind: z.string(),
  source_id: z.string().nullable(),
  invoice_id: z.string().nullable(),
  label: z.string(),
  amount_minor: Money,
  applied_minor: Money,
  refunded_minor: Money,
  forfeited_minor: Money,
  remaining_minor: Money,
  currency: Currency,
  status: z.enum(DEPOSIT_STATUSES),
  refundable: z.boolean(),
  cutoff_hours: z.number().int(),
  expires_at: When.nullable(),
  provider: z.string().nullable(),
  paid_at: When.nullable(),
  created_at: When,
});
export const DepositListQuery = ListQuery.extend({ status: z.enum(DEPOSIT_STATUSES).optional(), contact_id: Id.optional() });

export const PaymentPlan = z.object({
  id: Id,
  invoice_id: Id,
  invoice_number: z.string(),
  invoice_status: z.string(),
  contact_id: z.string().nullable(),
  contact_name: z.string().nullable(),
  contact_email: z.string().nullable(),
  status: z.enum(PLAN_STATUSES),
  total_minor: Money,
  paid_minor: Money,
  remaining_minor: Money,
  currency: Currency,
  instalment_count: z.number().int(),
  interval_unit: z.enum(INTERVAL_UNITS),
  autopay: z.boolean(),
  consent_text: z.string().nullable(),
  consent_at: When.nullable(),
  next_action_at: When.nullable(),
  created_at: When,
  completed_at: When.nullable(),
  cancelled_at: When.nullable(),
  cancel_reason: z.string().nullable(),
  instalments: z.array(z.object({ id: Id, seq: z.number().int(), due_at: When, amount_minor: Money, due_minor: Money.describe("Still to pay of it: payments and credits are off"), currency: Currency, status: z.enum(INSTALMENT_STATUSES), attempts: z.number().int(), error: z.string().nullable(), paid_at: When.nullable() })),
});
export const PaymentPlanListQuery = ListQuery.extend({ status: z.enum(PLAN_STATUSES).optional(), contact_id: Id.optional(), invoice_id: Id.optional() });

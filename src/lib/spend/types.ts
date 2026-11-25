import { z } from "zod";

/**
 * Employee spend — client-safe constants, DTOs and input schemas (no DB).
 * Shared by the server libs, the routes, the /spend page and crew mode.
 */

const CURRENCY_RE = /^[A-Z]{3}$/;
export const Currency = z.string().trim().toUpperCase().regex(CURRENCY_RE, "ISO 4217 code expected");

export const CLAIM_STATUSES = ["draft", "submitted", "approved", "rejected", "paid"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const ITEM_KINDS = ["expense", "mileage", "per_diem"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const ITEM_STATUSES = ["pending", "approved", "rejected"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const APPROVAL_STAGES = ["manager", "escalation", "finance"] as const;
export type ApprovalStage = (typeof APPROVAL_STAGES)[number];

export const REIMBURSEMENT_METHODS = ["bank_transfer", "payroll", "cash"] as const;
export type ReimbursementMethod = (typeof REIMBURSEMENT_METHODS)[number];

export const VEHICLE_TYPES = ["car", "motorcycle", "bicycle", "van", "electric_car"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const DISTANCE_UNITS = ["km", "mi"] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

export const VIOLATION_CODES = ["over_limit_claim", "over_limit_day", "over_limit_month", "missing_receipt", "weekend", "duplicate", "disallowed_category"] as const;
export type ViolationCode = (typeof VIOLATION_CODES)[number];

export interface Violation {
  code: ViolationCode;
  severity: "block" | "warn";
  message: string;
}

/** Reserved categories for computed lines. */
export const MILEAGE_CATEGORY = "mileage";
export const PER_DIEM_CATEGORY = "per_diem";

/* ─────────────────────────────── policy ─────────────────────────────── */

const Minor = z.number().int().min(0).max(1_000_000_000_000);
const Slug = z.string().trim().min(1).max(40).regex(/^[a-z0-9_]+$/, "lowercase slug expected");
const UserIds = z.array(z.string().trim().min(1).max(100)).max(50);

export const CategoryRuleSchema = z
  .object({
    key: Slug,
    label: z.string().trim().min(1).max(80),
    per_claim_limit_minor: Minor.nullable().optional(),
    per_day_limit_minor: Minor.nullable().optional(),
    per_month_limit_minor: Minor.nullable().optional(),
    /** Overrides the policy-wide threshold for this category. */
    receipt_required_above_minor: Minor.nullable().optional(),
  })
  .strict();
export type CategoryRule = z.infer<typeof CategoryRuleSchema>;

export const EscalationSchema = z.object({ above_minor: Minor, approver_user_ids: UserIds.min(1) }).strict();

export const PolicyConfigSchema = z
  .object({
    currency: Currency.default("USD"),
    categories: z.array(CategoryRuleSchema).min(1).max(60),
    /** Receipts are required for items above this amount (claim currency). 0 = always. */
    receipt_required_above_minor: Minor.default(2500),
    flag_weekend: z.boolean().default(true),
    mileage: z
      .object({
        unit: z.enum(DISTANCE_UNITS).default("km"),
        /** Minor units per km/mi by vehicle; decimals allowed (58.5 = 0.585 per unit). */
        rates: z.record(z.enum(VEHICLE_TYPES), z.number().min(0).max(100_000)).default({ car: 30 }),
      })
      .strict()
      .default({ unit: "km", rates: { car: 30 } }),
    per_diem: z
      .object({
        rates: z.array(z.object({ destination: z.string().trim().min(1).max(80), daily_minor: Minor }).strict()).max(200).default([]),
        default_daily_minor: Minor.default(0),
        /** First and last day of a multi-day trip paid at this percentage. */
        travel_day_pct: z.number().int().min(0).max(100).default(75),
      })
      .strict()
      .default({ rates: [], default_daily_minor: 0, travel_day_pct: 75 }),
    approval: z
      .object({
        /** Used when the claimant has no manager with a login. Empty = anyone who may edit billing. */
        approver_user_ids: UserIds.default([]),
        escalations: z.array(EscalationSchema).max(5).default([]),
        finance_approval: z.boolean().default(false),
        finance_user_ids: UserIds.default([]),
        /** Pending approvals older than this move to the next approver group (cron). */
        escalate_after_days: z.number().int().min(1).max(60).default(3),
      })
      .strict()
      .default({ approver_user_ids: [], escalations: [], finance_approval: false, finance_user_ids: [], escalate_after_days: 3 }),
    /** Remind claimants about drafts older than this (cron). */
    draft_reminder_days: z.number().int().min(1).max(90).default(7),
    default_reimbursement_method: z.enum(REIMBURSEMENT_METHODS).default("bank_transfer"),
  })
  .strict();
export type PolicyConfig = z.infer<typeof PolicyConfigSchema>;

export const DEFAULT_POLICY: PolicyConfig = PolicyConfigSchema.parse({
  currency: "USD",
  categories: [
    { key: "meals", label: "Meals", per_day_limit_minor: 7500 },
    { key: "travel", label: "Travel" },
    { key: "lodging", label: "Lodging", per_claim_limit_minor: 50000 },
    { key: "fuel", label: "Fuel" },
    { key: "materials", label: "Materials" },
    { key: "equipment", label: "Equipment" },
    { key: "software", label: "Software", per_month_limit_minor: 20000 },
    { key: "office", label: "Office supplies" },
    { key: "other", label: "Other" },
    { key: MILEAGE_CATEGORY, label: "Mileage" },
    { key: PER_DIEM_CATEGORY, label: "Per diem" },
  ],
});

export interface PolicyDTO {
  id: string | null;
  name: string;
  config: PolicyConfig;
  updated_at: string | null;
}

/* ─────────────────────────────── items / claims ─────────────────────────────── */

const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const Text = (max: number) => z.string().trim().max(max);
const FxRate = z.string().trim().max(32).regex(/^\d{1,12}(\.\d{1,10})?$/, "decimal rate expected").refine((v) => Number(v) > 0, "rate must be > 0");

const ItemBase = {
  spent_on: Ymd,
  notes: Text(2000).nullable().optional(),
  billable: z.boolean().default(false),
  contact_id: Text(100).nullable().optional(),
  project_id: Text(100).nullable().optional(),
  receipt_attachment_id: Text(100).nullable().optional(),
};

export const ExpenseItemInputSchema = z
  .object({
    kind: z.literal("expense"),
    ...ItemBase,
    merchant: Text(200).min(1),
    category: Slug,
    /** Amount as paid (incl. tax), in `currency`. */
    amount_minor: Minor.refine((n) => n > 0, "amount must be greater than zero"),
    tax_minor: Minor.default(0),
    currency: Currency.optional(),
    /** Manual FX rate (1 original = rate claim currency) when no org rate exists. */
    fx_rate: FxRate.optional(),
  })
  .strict();

export const MileageItemInputSchema = z
  .object({
    kind: z.literal("mileage"),
    ...ItemBase,
    mileage_from: Text(200).min(1),
    mileage_to: Text(200).min(1),
    distance: z.number().positive().max(100_000),
    vehicle: z.enum(VEHICLE_TYPES).default("car"),
    round_trip: z.boolean().default(false),
  })
  .strict();

export const PerDiemItemInputSchema = z
  .object({
    kind: z.literal("per_diem"),
    ...ItemBase,
    destination: Text(80).min(1),
    days: z.number().positive().max(366),
    /** Pay the first and last day at the policy travel-day percentage. */
    travel_days: z.boolean().default(false),
  })
  .strict();

export const ItemInputSchema = z.discriminatedUnion("kind", [ExpenseItemInputSchema, MileageItemInputSchema, PerDiemItemInputSchema]);
export type ItemInput = z.infer<typeof ItemInputSchema>;

export const ClaimInputSchema = z
  .object({
    title: Text(160).min(1),
    period_start: Ymd.nullable().optional(),
    period_end: Ymd.nullable().optional(),
    currency: Currency.optional(),
    notes: Text(2000).nullable().optional(),
    /** Finance/admin only: file on behalf of a staff member. */
    staff_id: Text(100).nullable().optional(),
  })
  .strict();
export type ClaimInput = z.infer<typeof ClaimInputSchema>;

export const ClaimPatchSchema = ClaimInputSchema.omit({ staff_id: true }).partial().strict();
export type ClaimPatch = z.infer<typeof ClaimPatchSchema>;

export const DecisionInputSchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    comment: Text(2000).nullable().optional(),
    /** Partial rejection: these items are rejected, the rest approved. */
    rejected_items: z.array(z.object({ id: Text(100).min(1), reason: Text(500).min(1) }).strict()).max(500).default([]),
  })
  .strict();
export type DecisionInput = z.infer<typeof DecisionInputSchema>;

export interface ItemDTO {
  id: string;
  claim_id: string;
  kind: ItemKind;
  spent_on: string;
  merchant: string | null;
  category: string;
  amount_minor: number;
  tax_minor: number;
  original_amount_minor: number;
  original_currency: string;
  fx_rate: string | null;
  receipt_attachment_id: string | null;
  notes: string | null;
  billable: boolean;
  contact_id: string | null;
  project_id: string | null;
  paid_by: "personal" | "company_card";
  mileage_from: string | null;
  mileage_to: string | null;
  distance: number | null;
  distance_unit: string | null;
  vehicle: string | null;
  destination: string | null;
  days: number | null;
  violations: Violation[];
  status: ItemStatus;
  rejection_reason: string | null;
  card_txn_id: string | null;
  expense_id: string | null;
  ocr: ReceiptSuggestion | null;
  created_at: string;
}

export interface ApprovalDTO {
  id: string;
  stage: string;
  level: number;
  approver_user_id: string | null;
  decision: string;
  comment: string | null;
  rejected_item_ids: string[];
  amount_minor: number;
  created_at: string;
}

export interface ClaimDTO {
  id: string;
  staff_id: string | null;
  staff_name: string | null;
  claimant_user_id: string | null;
  title: string;
  period_start: string | null;
  period_end: string | null;
  status: ClaimStatus;
  currency: string;
  total_minor: number;
  approved_minor: number;
  reimbursable_minor: number;
  tax_minor: number;
  item_count: number;
  flag_count: number;
  approval_stage: ApprovalStage | null;
  approval_level: number;
  approver_user_ids: string[];
  reimbursement_id: string | null;
  source: string;
  notes: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClaimDetail extends ClaimDTO {
  items: ItemDTO[];
  approvals: ApprovalDTO[];
  /** Computed for the caller: may they decide the current stage? */
  can_decide: boolean;
  can_edit: boolean;
}

export interface ReceiptSuggestion {
  source: "vision" | "pdf_text" | "pdf_llm" | "manual";
  merchant: string | null;
  date: string | null;
  total_minor: number | null;
  tax_minor: number | null;
  currency: string | null;
  /** Always true: suggestions are never saved without a person confirming them. */
  needs_confirmation: true;
}

export interface ReimbursementDTO {
  id: string;
  method: ReimbursementMethod;
  status: "scheduled" | "paid";
  currency: string;
  total_minor: number;
  claim_count: number;
  reference: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface CardTxnDTO {
  id: string;
  import_batch: string;
  card_last4: string | null;
  posted_on: string;
  merchant: string;
  amount_minor: number;
  currency: string;
  description: string | null;
  status: "unmatched" | "matched" | "ignored";
  matched_item_id: string | null;
  match_score: number | null;
}

/** Receipt files accepted for claims (subset of attachment types). */
export const RECEIPT_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export const RECEIPT_ACCEPT = "application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp";
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

export function isClaimStatus(v: unknown): v is ClaimStatus {
  return typeof v === "string" && (CLAIM_STATUSES as readonly string[]).includes(v);
}

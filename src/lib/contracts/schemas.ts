import { z } from "zod";
import { MergeFieldSchema } from "@/lib/documents/schemas";
import { isIsoDate } from "./pure";
import { BILLING_KINDS, CONTRACT_STATUSES, CONTRACT_TYPES, COUNTERPARTY_KINDS, OBLIGATION_KINDS, OBLIGATION_STATUSES } from "./types";
import { partialOf } from "@/lib/validation/partial";

/** Zod request schemas shared by the app routes, agent tools and the API v1 registry (client-safe). */

const Id = z.string().trim().min(1).max(100);
export const DateSchema = z.string().refine(isIsoDate, "Expected a YYYY-MM-DD date");
const Currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "ISO 4217 code expected");
const Tags = z.array(z.string().trim().min(1).max(40)).max(20);

export const ContractCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    counterparty_kind: z.enum(COUNTERPARTY_KINDS),
    counterparty_id: Id.nullable().optional(),
    counterparty_name: z.string().trim().max(200).nullable().optional(),
    counterparty_email: z.string().trim().email().max(320).nullable().optional(),
    owner_user_id: Id.nullable().optional(),
    contract_type: z.enum(CONTRACT_TYPES).optional(),
    value_minor: z.number().int().min(0).max(1_000_000_000_000).optional(),
    currency: Currency.optional(),
    start_date: DateSchema.nullable().optional(),
    end_date: DateSchema.nullable().optional(),
    /** Alternative to end_date: term length from start_date. */
    term_months: z.number().int().min(1).max(240).nullable().optional(),
    auto_renew: z.boolean().optional(),
    renewal_term_months: z.number().int().min(1).max(120).nullable().optional(),
    notice_period_days: z.number().int().min(0).max(730).nullable().optional(),
    governing_law: z.string().trim().max(120).nullable().optional(),
    parent_id: Id.nullable().optional(),
    quote_id: Id.nullable().optional(),
    tags: Tags.optional(),
    notes: z.string().max(20_000).nullable().optional(),
  })
  .strict();
export type ContractCreateInput = z.infer<typeof ContractCreateSchema>;

export const ContractPatchSchema = partialOf(ContractCreateSchema.omit({ term_months: true, quote_id: true })).strict();
export type ContractPatchInput = z.infer<typeof ContractPatchSchema>;

export const ContractListQuerySchema = z.object({
  status: z.enum(CONTRACT_STATUSES).optional(),
  type: z.enum(CONTRACT_TYPES).optional(),
  counterparty_kind: z.enum(COUNTERPARTY_KINDS).optional(),
  owner: z.string().max(100).optional(),
  tag: z.string().max(40).optional(),
  ending_within_days: z.coerce.number().int().min(0).max(3650).optional(),
});

const Signer = z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().email().max(320), role: z.string().trim().max(60).nullable().optional() }).strict();

export const ContractActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("generate_document"), template_id: Id, merge_data: z.record(z.string().max(60), z.string().max(20_000)).optional(), signers: z.array(Signer).max(10).optional() }).strict(),
  z.object({ action: z.literal("attach_document"), document_id: Id }).strict(),
  z.object({ action: z.literal("submit") }).strict(),
  z.object({ action: z.literal("reopen") }).strict(),
  z.object({ action: z.literal("send"), message: z.string().max(2000).nullable().optional(), expires_in_days: z.number().int().min(1).max(365).nullable().optional(), signers: z.array(Signer).max(10).optional() }).strict(),
  z.object({ action: z.literal("sync") }).strict(),
  z.object({ action: z.literal("renew"), term_months: z.number().int().min(1).max(120).nullable().optional(), value_minor: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(), note: z.string().max(2000).nullable().optional() }).strict(),
  z.object({ action: z.literal("let_expire") }).strict(),
  z.object({ action: z.literal("terminate"), reason: z.string().trim().min(3).max(2000), effective_date: DateSchema.nullable().optional() }).strict(),
  z.object({ action: z.literal("link_billing"), billing_kind: z.enum(BILLING_KINDS).nullable(), billing_ref_id: Id.nullable() }).strict(),
  z.object({
    action: z.literal("create_schedule"),
    amount_minor: z.number().int().min(1).max(1_000_000_000_000),
    interval: z.enum(["weekly", "monthly", "quarterly", "yearly"]).default("monthly"),
    auto_send: z.boolean().default(false),
  }).strict(),
]);
export type ContractAction = z.infer<typeof ContractActionSchema>;

export const ApprovalDecisionSchema = z
  .object({ decision: z.enum(["approved", "rejected"]), comment: z.string().trim().max(2000).nullable().optional() })
  .strict();

export const ClauseCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    category: z.string().trim().min(1).max(60).optional(),
    body_md: z.string().trim().min(1).max(50_000),
    fallback_positions: z.array(z.string().trim().min(1).max(5000)).max(10).optional(),
    approved: z.boolean().optional(),
  })
  .strict();
export const ClausePatchSchema = partialOf(ClauseCreateSchema).extend({ archived: z.boolean().optional() }).strict();

export const ContractTemplateCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    contract_type: z.enum(CONTRACT_TYPES).optional(),
    intro_md: z.string().max(50_000).optional(),
    clause_ids: z.array(Id).max(60).optional(),
    document_template_id: Id.nullable().optional(),
    fields: z.array(MergeFieldSchema).max(60).optional(),
  })
  .strict();
export const ContractTemplatePatchSchema = partialOf(ContractTemplateCreateSchema).strict();

export const ApprovalRuleCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    priority: z.number().int().min(0).max(10_000).optional(),
    contract_types: z.array(z.enum(CONTRACT_TYPES)).max(CONTRACT_TYPES.length).optional(),
    min_value_minor: z.number().int().min(0).nullable().optional(),
    max_value_minor: z.number().int().min(0).nullable().optional(),
    currency: Currency.nullable().optional(),
    approver_user_ids: z.array(Id).min(1).max(10),
    active: z.boolean().optional(),
  })
  .strict();
export const ApprovalRulePatchSchema = partialOf(ApprovalRuleCreateSchema).strict();

export const ObligationCreateSchema = z
  .object({
    kind: z.enum(OBLIGATION_KINDS),
    title: z.string().trim().min(1).max(200),
    detail: z.string().trim().max(4000).nullable().optional(),
    due_date: DateSchema.nullable().optional(),
    remind_days_before: z.number().int().min(0).max(365).optional(),
    owner_user_id: Id.nullable().optional(),
    source: z.enum(["manual", "extracted"]).optional(),
  })
  .strict();
export const ObligationPatchSchema = partialOf(ObligationCreateSchema.omit({ source: true })).extend({ status: z.enum(OBLIGATION_STATUSES).optional() }).strict();

export const SavedViewCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    filters: z
      .object({
        status: z.enum(CONTRACT_STATUSES).nullable().optional(),
        type: z.enum(CONTRACT_TYPES).nullable().optional(),
        counterparty_kind: z.enum(COUNTERPARTY_KINDS).nullable().optional(),
        owner: z.string().max(100).nullable().optional(),
        tag: z.string().max(40).nullable().optional(),
        q: z.string().max(200).nullable().optional(),
        ending_within_days: z.number().int().min(0).max(3650).nullable().optional(),
      })
      .strict(),
  })
  .strict();

export const ExtractRequestSchema = z
  .object({
    text: z.string().max(200_000).optional(),
    attachment_id: Id.optional(),
    /** Stored on the suggestion for the confirm step; the extraction never writes. */
    contract_id: Id.nullable().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.text?.trim()) || Boolean(v.attachment_id), { message: "Provide text or an attachment_id" });

export const RiskRequestSchema = z.object({ save_notes: z.boolean().optional() }).strict();

export const FromQuoteSchema = z
  .object({
    quote_id: Id,
    title: z.string().trim().min(1).max(200).optional(),
    contract_type: z.enum(CONTRACT_TYPES).optional(),
    start_date: DateSchema.nullable().optional(),
    term_months: z.number().int().min(1).max(240).nullable().optional(),
  })
  .strict();

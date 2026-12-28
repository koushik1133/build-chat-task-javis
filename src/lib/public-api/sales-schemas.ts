import { z } from "zod";
import { FORM_STATUSES, SUBMISSION_STATUSES } from "@/lib/forms/types";
import { DEAL_SOURCES, DEAL_STATUSES, LOST_REASONS, STAGE_KINDS } from "@/lib/sales/types";
import { ListQuery, SearchListQuery } from "./schemas";

/** /api/v1 schemas for sales (forms, deals, pipelines, lead scores). Response shapes document the lib DTOs. */

const Id = z.string().min(1).max(100);
const Money = z.number().int().describe("Minor units (cents)");
const Currency = z.string().length(3);
const When = z.string().min(1).max(40).describe("ISO-8601 timestamp");

export const Pipeline = z.object({
  id: Id,
  name: z.string(),
  stages: z.array(z.object({ id: z.string(), name: z.string(), probability: z.number().int(), kind: z.enum(STAGE_KINDS) })),
  is_default: z.boolean(),
  created_at: When,
});

export const Deal = z.object({
  id: Id,
  title: z.string(),
  pipeline_id: Id,
  stage_id: z.string(),
  stage_name: z.string(),
  status: z.enum(DEAL_STATUSES),
  contact_id: z.string().nullable(),
  contact_name: z.string().nullable(),
  value_minor: Money,
  currency: Currency,
  probability: z.number().int(),
  probability_override: z.number().int().nullable(),
  weighted_minor: Money,
  expected_close: z.string().nullable(),
  owner_user_id: z.string().nullable(),
  lost_reason: z.enum(LOST_REASONS).nullable(),
  source: z.enum(DEAL_SOURCES),
  next_step: z.string().nullable(),
  next_step_at: When.nullable(),
  stage_entered_at: When,
  closed_at: When.nullable(),
  version: z.number().int(),
  created_at: When,
  updated_at: When,
});
export const DealListQuery = SearchListQuery.extend({
  status: z.enum(DEAL_STATUSES).optional(),
  pipeline_id: Id.optional(),
  stage_id: z.string().max(40).optional(),
  owner_user_id: Id.optional(),
  contact_id: Id.optional(),
});

export const Form = z.object({
  id: Id,
  name: z.string(),
  slug: z.string(),
  status: z.enum(FORM_STATUSES),
  definition: z.record(z.string(), z.unknown()).describe("Title, intro and steps with their fields"),
  stats: z.object({ views: z.number().int(), starts: z.number().int(), submissions: z.number().int(), conversion_pct: z.number().nullable() }),
  created_at: When,
  updated_at: When,
});
export const FormListQuery = ListQuery.extend({ status: z.enum(FORM_STATUSES).optional() });

export const FormSubmission = z.object({
  id: Id,
  form_id: Id,
  contact_id: z.string().nullable(),
  contact_name: z.string().nullable(),
  contact_created: z.boolean().describe("False when the sender matched a contact that already existed"),
  email: z.string().nullable(),
  answers: z.record(z.string(), z.unknown()),
  files: z.record(z.string(), z.object({ attachment_id: Id, name: z.string() })),
  utm: z.record(z.string(), z.string()),
  status: z.enum(SUBMISSION_STATUSES),
  actions_status: z.string(),
  result: z.record(z.string(), z.unknown()),
  created_at: When,
});
export const FormSubmissionListQuery = ListQuery.extend({ form_id: Id.optional(), contact_id: Id.optional(), status: z.enum(SUBMISSION_STATUSES).optional() });

export const LeadScore = z.object({
  contact_id: Id,
  contact_name: z.string().nullable(),
  contact_email: z.string().nullable(),
  score: z.number().int(),
  fit_score: z.number().int(),
  activity_score: z.number().int(),
  band: z.enum(["cold", "warm", "qualified"]),
  breakdown: z.array(z.record(z.string(), z.unknown())),
  qualified_at: When.nullable(),
  owner_user_id: z.string().nullable(),
  computed_at: When,
});
export const LeadScoreListQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional(), band: z.enum(["cold", "warm", "qualified"]).optional() });

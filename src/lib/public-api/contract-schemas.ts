import { z } from "zod";
import { Id, ListQuery } from "./schemas";
import { CONTRACT_STATUSES, CONTRACT_TYPES, COUNTERPARTY_KINDS, OBLIGATION_KINDS, OBLIGATION_STATUSES } from "@/lib/contracts/types";

/** API v1 schemas for contract lifecycle management (Phase 13). */

const Iso = z.string().describe("ISO-8601 timestamp");
const Day = z.string().describe("Calendar date YYYY-MM-DD");
const Money = z.number().int().describe("Minor units (e.g. cents)");

export const ContractObj = z.object({
  id: Id,
  number: z.string(),
  title: z.string(),
  counterparty_kind: z.enum(COUNTERPARTY_KINDS),
  counterparty_id: z.string().nullable(),
  counterparty_name: z.string().nullable(),
  counterparty_email: z.string().nullable(),
  owner_user_id: z.string().nullable(),
  contract_type: z.enum(CONTRACT_TYPES),
  status: z.enum(CONTRACT_STATUSES),
  approval_status: z.enum(["none", "pending", "approved", "rejected", "not_required"]),
  value_minor: Money,
  currency: z.string(),
  billing_kind: z.enum(["schedule", "membership"]).nullable(),
  billing_ref_id: z.string().nullable(),
  start_date: Day.nullable(),
  end_date: Day.nullable(),
  auto_renew: z.boolean(),
  renewal_term_months: z.number().int().nullable(),
  notice_period_days: z.number().int().nullable(),
  notice_deadline: Day.nullable().describe("end_date minus notice_period_days"),
  governing_law: z.string().nullable(),
  document_id: z.string().nullable(),
  parent_id: z.string().nullable(),
  quote_id: z.string().nullable(),
  tags: z.array(z.string()),
  current_version: z.number().int(),
  renewal_count: z.number().int(),
  signed_at: Iso.nullable(),
  terminated_at: Iso.nullable(),
  termination_reason: z.string().nullable(),
  created_at: Iso,
  updated_at: Iso,
});

export const ContractListQuery = ListQuery.extend({
  q: z.string().max(200).optional().describe("Search number, title or counterparty"),
  status: z.enum(CONTRACT_STATUSES).optional(),
  type: z.enum(CONTRACT_TYPES).optional(),
  counterparty_kind: z.enum(COUNTERPARTY_KINDS).optional(),
  ending_within_days: z.coerce.number().int().min(0).max(3650).optional().describe("Only contracts whose end date is within N days from today"),
});

export const ContractObligationObj = z.object({
  id: Id,
  contract_id: z.string(),
  kind: z.enum(OBLIGATION_KINDS),
  title: z.string(),
  detail: z.string().nullable(),
  due_date: Day.nullable(),
  remind_days_before: z.number().int(),
  status: z.enum(OBLIGATION_STATUSES),
  source: z.enum(["manual", "extracted", "system"]),
  owner_user_id: z.string().nullable(),
  reminded_at: Iso.nullable(),
  task_id: z.string().nullable(),
  created_at: Iso,
});

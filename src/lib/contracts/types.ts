/** Contract lifecycle types and constants (client-safe: no DB imports). */

export const CONTRACT_TYPES = ["msa", "nda", "sow", "lease", "service_agreement", "vendor", "other"] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const CONTRACT_TYPE_LABELS: Record<ContractType, string> = {
  msa: "MSA",
  nda: "NDA",
  sow: "SOW",
  lease: "Lease",
  service_agreement: "Service agreement",
  vendor: "Vendor",
  other: "Other",
};

export const CONTRACT_STATUSES = ["draft", "in_review", "approved", "sent", "signed", "active", "expired", "terminated", "renewed"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const COUNTERPARTY_KINDS = ["customer", "supplier", "partner", "employee"] as const;
export type CounterpartyKind = (typeof COUNTERPARTY_KINDS)[number];

export const APPROVAL_STATUSES = ["none", "pending", "approved", "rejected", "not_required"] as const;
export type ContractApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const APPROVAL_STEP_STATUSES = ["waiting", "pending", "approved", "rejected", "skipped"] as const;
export type ApprovalStepStatus = (typeof APPROVAL_STEP_STATUSES)[number];

export const OBLIGATION_KINDS = ["payment_terms", "sla", "deliverable", "renewal", "notice", "expiry", "other"] as const;
export type ObligationKind = (typeof OBLIGATION_KINDS)[number];

export const OBLIGATION_STATUSES = ["open", "done", "waived"] as const;
export type ObligationStatus = (typeof OBLIGATION_STATUSES)[number];

export const BILLING_KINDS = ["schedule", "membership"] as const;
export type BillingKind = (typeof BILLING_KINDS)[number];

export const VERSION_KINDS = ["draft", "sent", "amendment", "renewal"] as const;
export type VersionKind = (typeof VERSION_KINDS)[number];

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent" | "violet";

export const CONTRACT_STATUS_TONE: Record<ContractStatus, Tone> = {
  draft: "neutral",
  in_review: "warning",
  approved: "accent",
  sent: "info",
  signed: "violet",
  active: "success",
  expired: "neutral",
  terminated: "danger",
  renewed: "success",
};

export const CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  draft: "Draft",
  in_review: "In review",
  approved: "Approved",
  sent: "Out for signature",
  signed: "Signed",
  active: "Active",
  expired: "Expired",
  terminated: "Terminated",
  renewed: "Renewed",
};

export interface ContractDTO {
  id: string;
  number: string;
  title: string;
  counterparty_kind: CounterpartyKind;
  counterparty_id: string | null;
  counterparty_name: string | null;
  counterparty_email: string | null;
  owner_user_id: string | null;
  contract_type: ContractType;
  status: ContractStatus;
  approval_status: ContractApprovalStatus;
  approval_round: number;
  value_minor: number;
  currency: string;
  billing_kind: BillingKind | null;
  billing_ref_id: string | null;
  start_date: string | null;
  end_date: string | null;
  auto_renew: boolean;
  renewal_term_months: number | null;
  notice_period_days: number | null;
  /** end_date − notice_period_days (last day to give notice), when both are set. */
  notice_deadline: string | null;
  governing_law: string | null;
  document_id: string | null;
  parent_id: string | null;
  quote_id: string | null;
  template_id: string | null;
  tags: string[];
  notes: string | null;
  current_version: number;
  renewal_count: number;
  signed_at: string | null;
  activated_at: string | null;
  expired_at: string | null;
  terminated_at: string | null;
  termination_reason: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContractVersionDTO {
  id: string;
  version: number;
  change_kind: VersionKind;
  document_id: string | null;
  body_hash: string | null;
  redline_summary: string | null;
  start_date: string | null;
  end_date: string | null;
  value_minor: number | null;
  created_by: string | null;
  created_at: string;
}

export interface ClauseDTO {
  id: string;
  title: string;
  category: string;
  body_md: string;
  fallback_positions: string[];
  approved: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface ContractTemplateDTO {
  id: string;
  name: string;
  contract_type: ContractType;
  intro_md: string;
  clause_ids: string[];
  document_template_id: string | null;
  fields: Array<{ key: string; label: string; source: "contact" | "org" | "custom"; required?: boolean }>;
  created_at: string;
  updated_at: string;
}

export interface ApprovalRuleDTO {
  id: string;
  name: string;
  priority: number;
  contract_types: ContractType[];
  min_value_minor: number | null;
  max_value_minor: number | null;
  currency: string | null;
  approver_user_ids: string[];
  active: boolean;
  created_at: string;
}

export interface ApprovalStepDTO {
  id: string;
  contract_id: string;
  rule_id: string | null;
  round: number;
  step_index: number;
  approver_user_id: string;
  status: ApprovalStepStatus;
  comment: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface ObligationDTO {
  id: string;
  contract_id: string;
  kind: ObligationKind;
  title: string;
  detail: string | null;
  due_date: string | null;
  remind_days_before: number;
  status: ObligationStatus;
  source: "manual" | "extracted" | "system";
  owner_user_id: string | null;
  reminded_at: string | null;
  task_id: string | null;
  created_at: string;
}

export interface ContractFilters {
  status?: ContractStatus | null;
  type?: ContractType | null;
  counterparty_kind?: CounterpartyKind | null;
  owner?: string | null;
  tag?: string | null;
  q?: string | null;
  /** Only contracts whose end date falls within this many days from today. */
  ending_within_days?: number | null;
}

export interface SavedViewDTO {
  id: string;
  name: string;
  filters: ContractFilters;
  created_at: string;
}

/** Contract-specific merge keys offered by the template builder (filled automatically). */
export const CONTRACT_MERGE_FIELDS: Array<{ key: string; label: string }> = [
  { key: "contract.number", label: "Contract number" },
  { key: "contract.title", label: "Contract title" },
  { key: "contract.type", label: "Contract type" },
  { key: "contract.value", label: "Contract value" },
  { key: "contract.start_date", label: "Start date" },
  { key: "contract.end_date", label: "End date" },
  { key: "contract.renewal_term_months", label: "Renewal term (months)" },
  { key: "contract.notice_period_days", label: "Notice period (days)" },
  { key: "contract.governing_law", label: "Governing law" },
  { key: "counterparty.name", label: "Counterparty name" },
  { key: "counterparty.email", label: "Counterparty email" },
];

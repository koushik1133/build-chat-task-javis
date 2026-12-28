import { minorToMajor } from "@/lib/money/minor";
/**
 * Recruiting constants, DTOs and pure rules (client-safe: no DB imports).
 * Stage transitions, application-form validation and scorecard blindness
 * live here so the UI, the routes and the unit tests share one definition.
 */

export const POSTING_STATUSES = ["draft", "open", "closed"] as const;
export type PostingStatus = (typeof POSTING_STATUSES)[number];

export const POSTING_EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "temporary", "internship"] as const;
export type PostingEmploymentType = (typeof POSTING_EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_LABELS: Record<PostingEmploymentType, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  temporary: "Temporary",
  internship: "Internship",
};

export const SALARY_PERIODS = ["year", "month", "hour"] as const;
export type SalaryPeriod = (typeof SALARY_PERIODS)[number];

export const APPLICATION_STATUSES = ["active", "rejected", "hired", "withdrawn"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const REJECTION_REASONS = ["not_qualified", "experience", "skills", "compensation", "location", "withdrew", "position_filled", "no_show", "other"] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];
export const REJECTION_LABELS: Record<RejectionReason, string> = {
  not_qualified: "Does not meet requirements",
  experience: "Not enough relevant experience",
  skills: "Skills gap",
  compensation: "Compensation mismatch",
  location: "Location / right to work",
  withdrew: "Candidate withdrew",
  position_filled: "Position filled",
  no_show: "No-show",
  other: "Other",
};

export const RECOMMENDATIONS = ["strong_no", "no", "yes", "strong_yes"] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];
export const RECOMMENDATION_LABELS: Record<Recommendation, string> = { strong_no: "Strong no", no: "No", yes: "Yes", strong_yes: "Strong yes" };

export const INTERVIEW_MODES = ["self_schedule", "proposed", "fixed"] as const;
export type InterviewMode = (typeof INTERVIEW_MODES)[number];
export const INTERVIEW_STATUSES = ["invited", "scheduled", "completed", "cancelled"] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];

export const OFFER_STATUSES = ["draft", "sent", "accepted", "declined", "void"] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const FORM_FIELD_TYPES = ["text", "textarea", "email", "url", "phone", "select", "checkbox", "number"] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export interface FormField {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options?: string[];
}

export interface Stage {
  key: string;
  label: string;
}

export interface Criterion {
  key: string;
  label: string;
}

/** Terminal stages are always present at the end of every pipeline. */
export const HIRED_STAGE = "hired";
export const REJECTED_STAGE = "rejected";
export const FIRST_STAGE = "applied";

export const DEFAULT_STAGES: readonly Stage[] = [
  { key: "applied", label: "Applied" },
  { key: "screen", label: "Screen" },
  { key: "interview", label: "Interview" },
  { key: "offer", label: "Offer" },
  { key: "hired", label: "Hired" },
  { key: "rejected", label: "Rejected" },
];

export const DEFAULT_CRITERIA: readonly Criterion[] = [
  { key: "skills", label: "Role skills" },
  { key: "communication", label: "Communication" },
  { key: "problem_solving", label: "Problem solving" },
  { key: "values", label: "Values & collaboration" },
];

export const MAX_STAGES = 12;
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

export function keyify(label: string): string {
  const k = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return /^[a-z]/.test(k) ? k : `s_${k}`.slice(0, 40);
}

export function slugifyTitle(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "")
      .slice(0, 60) || "job"
  );
}

/**
 * Normalise a posting's pipeline: unique valid keys, "applied" first, and the
 * terminal "hired" / "rejected" stages last (added when missing). Pure.
 */
export function normalizeStages(input: ReadonlyArray<{ key?: string; label: string }> | null | undefined): Stage[] {
  const src = input && input.length ? input : DEFAULT_STAGES;
  const seen = new Set<string>();
  const middle: Stage[] = [];
  let applied: Stage = { key: FIRST_STAGE, label: "Applied" };
  let hired: Stage = { key: HIRED_STAGE, label: "Hired" };
  let rejected: Stage = { key: REJECTED_STAGE, label: "Rejected" };
  for (const s of src) {
    const label = String(s.label ?? "").trim().slice(0, 60);
    if (!label) continue;
    const key = s.key && KEY_RE.test(s.key) ? s.key : keyify(label);
    if (seen.has(key)) continue;
    seen.add(key);
    if (key === FIRST_STAGE) applied = { key, label };
    else if (key === HIRED_STAGE) hired = { key, label };
    else if (key === REJECTED_STAGE) rejected = { key, label };
    else middle.push({ key, label });
  }
  return [applied, ...middle.slice(0, MAX_STAGES - 3), hired, rejected];
}

export function normalizeCriteria(input: ReadonlyArray<{ key?: string; label: string }> | null | undefined): Criterion[] {
  const src = input && input.length ? input : DEFAULT_CRITERIA;
  const out: Criterion[] = [];
  const seen = new Set<string>();
  for (const c of src) {
    const label = String(c.label ?? "").trim().slice(0, 80);
    if (!label) continue;
    const key = c.key && KEY_RE.test(c.key) ? c.key : keyify(label);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label });
    if (out.length >= 12) break;
  }
  return out;
}

export type TransitionCheck = { ok: true; reopen: boolean } | { ok: false; reason: string };

/**
 * May an application move from `from` to `to`? Pure; unit-tested.
 * - unknown stages are refused; moving to the current stage is refused
 * - hired is terminal and is only reached through the hire flow
 * - rejected needs a reason; a rejected application may be reopened into any open stage
 */
export function checkTransition(stages: readonly Stage[], app: { stage: string; status: ApplicationStatus }, to: string, opts: { reason?: string | null } = {}): TransitionCheck {
  const keys = new Set(stages.map((s) => s.key));
  if (!keys.has(to)) return { ok: false, reason: `Unknown stage "${to}"` };
  if (app.status === "hired" || app.stage === HIRED_STAGE) return { ok: false, reason: "Hired applications cannot change stage" };
  if (app.status === "withdrawn") return { ok: false, reason: "The candidate withdrew this application" };
  if (to === HIRED_STAGE) return { ok: false, reason: "Use the hire action (or an accepted offer) to mark a candidate hired" };
  if (to === app.stage) return { ok: false, reason: "The application is already in that stage" };
  if (to === REJECTED_STAGE) {
    if (!opts.reason) return { ok: false, reason: "A rejection reason is required" };
    return { ok: true, reopen: false };
  }
  return { ok: true, reopen: app.status === "rejected" || app.stage === REJECTED_STAGE };
}

/* ---------- application form ---------- */

export const BUILTIN_FIELD_KEYS = ["full_name", "email", "phone", "location", "links", "cover_letter"] as const;

export function normalizeFormFields(input: ReadonlyArray<Partial<FormField> & { label: string }> | null | undefined): FormField[] {
  const out: FormField[] = [];
  const seen = new Set<string>(BUILTIN_FIELD_KEYS);
  for (const f of input ?? []) {
    const label = String(f.label ?? "").trim().slice(0, 120);
    if (!label) continue;
    const key = f.key && KEY_RE.test(f.key) ? f.key : keyify(label);
    if (seen.has(key)) continue;
    seen.add(key);
    const type: FormFieldType = (FORM_FIELD_TYPES as readonly string[]).includes(String(f.type)) ? (f.type as FormFieldType) : "text";
    const options = type === "select" ? (f.options ?? []).map((o) => String(o).trim().slice(0, 80)).filter(Boolean).slice(0, 30) : undefined;
    out.push({ key, label, type, required: Boolean(f.required), ...(options ? { options } : {}) });
    if (out.length >= 20) break;
  }
  return out;
}

export type AnswerValue = string | number | boolean;

/** Validate custom-field answers against the posting's form. Unknown keys are dropped. Pure. */
export function validateAnswers(fields: readonly FormField[], raw: Record<string, unknown>): { ok: boolean; errors: Record<string, string>; answers: Record<string, AnswerValue> } {
  const errors: Record<string, string> = {};
  const answers: Record<string, AnswerValue> = {};
  for (const f of fields) {
    const v = raw[f.key];
    const empty = v === undefined || v === null || (typeof v === "string" && !v.trim()) || (f.type === "checkbox" && v !== true);
    if (empty) {
      if (f.required) errors[f.key] = `${f.label} is required`;
      continue;
    }
    switch (f.type) {
      case "checkbox":
        answers[f.key] = true;
        break;
      case "number": {
        const n = typeof v === "number" ? v : Number(v);
        if (!Number.isFinite(n)) errors[f.key] = `${f.label} must be a number`;
        else answers[f.key] = n;
        break;
      }
      case "select": {
        const s = String(v);
        if (!(f.options ?? []).includes(s)) errors[f.key] = `${f.label}: pick one of the options`;
        else answers[f.key] = s;
        break;
      }
      case "email": {
        const s = String(v).trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) errors[f.key] = `${f.label} must be an email address`;
        else answers[f.key] = s.slice(0, 320);
        break;
      }
      case "url": {
        const s = String(v).trim();
        if (!/^https?:\/\/[^\s]+$/i.test(s)) errors[f.key] = `${f.label} must be a link starting with http(s)://`;
        else answers[f.key] = s.slice(0, 500);
        break;
      }
      default:
        answers[f.key] = String(v).trim().slice(0, f.type === "textarea" ? 5000 : 500);
    }
  }
  return { ok: Object.keys(errors).length === 0, errors, answers };
}

/* ---------- scorecards ---------- */

export interface ScorecardRating {
  key: string;
  label: string;
  rating: number | null;
  note?: string | null;
}

export interface ScorecardDTO {
  id: string;
  application_id: string;
  interview_key: string;
  interviewer_id: string;
  interviewer_name: string | null;
  ratings: ScorecardRating[];
  recommendation: Recommendation | null;
  notes: string | null;
  status: "draft" | "submitted";
  submitted_at: string | null;
  updated_at: string;
}

export interface ScorecardView {
  /** Scorecards this viewer may read (own drafts + allowed submitted ones). */
  visible: ScorecardDTO[];
  /** Submitted scorecards by others the viewer cannot see yet (blind until they submit their own). */
  hidden: number;
  /** True when the viewer has submitted their own scorecard for this application. */
  submittedOwn: boolean;
}

/**
 * Blind feedback: an interviewer sees other interviewers' scorecards only
 * after submitting their own for the same application. Drafts are private to
 * their author. Admins (team editors) see every submitted scorecard. Pure.
 */
export function blindScorecards(cards: readonly ScorecardDTO[], viewer: { userId: string; seeAll: boolean }): ScorecardView {
  const submittedOwn = cards.some((c) => c.interviewer_id === viewer.userId && c.status === "submitted");
  const visible: ScorecardDTO[] = [];
  let hidden = 0;
  for (const c of cards) {
    if (c.interviewer_id === viewer.userId) visible.push(c);
    else if (c.status !== "submitted") continue;
    else if (viewer.seeAll || submittedOwn) visible.push(c);
    else hidden++;
  }
  return { visible, hidden, submittedOwn };
}

/** Mean rating over rated criteria (1–5), or null. Pure. */
export function scorecardAverage(ratings: readonly ScorecardRating[]): number | null {
  const vals = ratings.map((r) => r.rating).filter((n): n is number => typeof n === "number" && n >= 1 && n <= 5);
  if (!vals.length) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
}

/* ---------- DTOs ---------- */

export interface PostingDTO {
  id: string;
  slug: string;
  title: string;
  department: string | null;
  location: string | null;
  employment_type: PostingEmploymentType;
  remote: boolean;
  salary_min_minor: number | null;
  salary_max_minor: number | null;
  salary_currency: string | null;
  salary_period: SalaryPeriod | null;
  description_md: string;
  status: PostingStatus;
  is_public: boolean;
  form_fields: FormField[];
  stages: Stage[];
  scorecard_criteria: Criterion[];
  hiring_manager_id: string | null;
  interviewer_ids: string[];
  booking_type_id: string | null;
  offer_template_id: string | null;
  onboarding_template_id: string | null;
  opened_at: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
  counts?: Record<string, number>;
}

export interface PublicPostingDTO {
  slug: string;
  title: string;
  department: string | null;
  location: string | null;
  employment_type: PostingEmploymentType;
  remote: boolean;
  salary_min_minor: number | null;
  salary_max_minor: number | null;
  salary_currency: string | null;
  salary_period: SalaryPeriod | null;
  description_md: string;
  form_fields: FormField[];
  opened_at: string | null;
}

export interface CandidateDTO {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  location: string | null;
  links: string[];
  source: string;
  tags: string[];
  consent_at: string | null;
  hired_at: string | null;
  created_at: string;
  last_activity_at: string;
}

export interface SubmittedDetails {
  full_name: string;
  phone: string | null;
  location: string | null;
  links: string[];
}

export interface ApplicationDTO {
  id: string;
  posting_id: string;
  posting_title: string | null;
  candidate_id: string;
  candidate_name: string;
  candidate_email: string;
  stage: string;
  status: ApplicationStatus;
  rejection_reason: RejectionReason | null;
  rejection_note: string | null;
  answers: Record<string, AnswerValue>;
  cover_letter: string | null;
  /** Set when a public applicant typed details that differ from the candidate already on file. Unverified. */
  submitted_details: SubmittedDetails | null;
  cv_attachment_id: string | null;
  has_cv_text: boolean;
  source: string;
  ai_summary: AiSummary | null;
  ai_summary_at: string | null;
  stage_changed_at: string;
  created_at: string;
  updated_at: string;
}

export interface AiSummary {
  summary: string;
  strengths: string[];
  concerns: string[];
  fit_notes: string;
  /** Requirements the model could not assess from the material (refuse-to-guess). */
  unknowns: string[];
  /** Always true: the summary is a draft for a human reviewer and never moves the candidate. */
  draft: true;
  insufficient: boolean;
}

export interface TimelineEntry {
  id: string;
  kind: string;
  actor_id: string | null;
  data: Record<string, unknown>;
  created_at: string;
}

export interface InterviewDTO {
  id: string;
  application_id: string;
  title: string;
  mode: InterviewMode;
  booking_type_id: string | null;
  booking_id: string | null;
  proposed_slots: string[];
  scheduled_at: string | null;
  duration_minutes: number;
  location: string | null;
  interviewer_ids: string[];
  status: InterviewStatus;
  invited_at: string | null;
  created_at: string;
}

export interface OfferDTO {
  id: string;
  application_id: string;
  document_id: string | null;
  document_status: string | null;
  status: OfferStatus;
  title: string;
  start_date: string | null;
  salary_minor: number | null;
  currency: string | null;
  salary_period: SalaryPeriod | null;
  invite_role: string | null;
  sent_at: string | null;
  accepted_at: string | null;
  declined_at: string | null;
  hired_staff_id: string | null;
  created_at: string;
}

/** Map a posting's employment type onto the workforce staff profile's. Pure. */
export function staffEmploymentType(t: PostingEmploymentType): "full_time" | "part_time" | "contractor" {
  if (t === "contract" || t === "temporary") return "contractor";
  if (t === "part_time" || t === "internship") return "part_time";
  return "full_time";
}

/** Human salary range ("USD 60,000–80,000 / year"), or null. Pure. */
export function salaryLabel(p: Pick<PostingDTO, "salary_min_minor" | "salary_max_minor" | "salary_currency" | "salary_period">): string | null {
  if (p.salary_min_minor == null && p.salary_max_minor == null) return null;
  const cur = p.salary_currency ?? "";
  const fmt = (n: number) => minorToMajor(n, cur || "USD").toLocaleString("en-US", { maximumFractionDigits: 0 });
  const range =
    p.salary_min_minor != null && p.salary_max_minor != null
      ? `${fmt(p.salary_min_minor)}–${fmt(p.salary_max_minor)}`
      : p.salary_min_minor != null
        ? `from ${fmt(p.salary_min_minor)}`
        : `up to ${fmt(p.salary_max_minor as number)}`;
  return `${cur} ${range}${p.salary_period ? ` / ${p.salary_period}` : ""}`.trim();
}

import { z } from "zod";
import { FIELD_TYPES, SUBMISSION_STATUSES, CONDITION_OPS, MAX_STEPS, MAX_FIELDS, definitionIssues, wantedParams } from "./types.shared";
export * from "./types.shared";

/**
 * Forms: definition schema, conditional visibility and answer validation.
 * Pure and client-safe: the public page, the builder preview and the submit
 * route all use the same functions, so what the visitor sees is what the
 * server enforces.
 */
export type FieldType = (typeof FIELD_TYPES)[number];

export const FORM_STATUSES = ["draft", "published", "archived"] as const;
export type FormStatus = (typeof FORM_STATUSES)[number];
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

/** What a text field fills in on a new contact. */
export const CONTACT_ROLES = ["full_name", "company", "role"] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
export type ConditionOp = (typeof CONDITION_OPS)[number];

export const CONSENT_FIELD_PURPOSES = ["marketing_email", "marketing_sms", "marketing_voice", "terms"] as const;
export type ConsentFieldPurpose = (typeof CONSENT_FIELD_PURPOSES)[number];

const Key = z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lower case letters, numbers and underscores").refine((k) => k !== "constructor", "Choose another key");

export const ConditionSchema = z.object({ field: Key, op: z.enum(CONDITION_OPS), value: z.string().trim().max(200).default("") }).strict();
export type Condition = z.infer<typeof ConditionSchema>;

export const FieldSchema = z
  .object({
    key: Key,
    type: z.enum(FIELD_TYPES),
    label: z.string().trim().min(1).max(300),
    help: z.string().trim().max(500).default(""),
    required: z.boolean().default(false),
    options: z.array(z.string().trim().min(1).max(120)).max(40).default([]),
    /** Number range. */
    min: z.number().finite().nullable().default(null),
    max: z.number().finite().nullable().default(null),
    /** Consent fields: what is being agreed to. */
    purpose: z.enum(CONSENT_FIELD_PURPOSES).nullable().default(null),
    /** Hidden fields: the link parameter to capture. */
    param: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/).nullable().default(null),
    contact_role: z.enum(CONTACT_ROLES).nullable().default(null),
    show_if: ConditionSchema.nullable().default(null),
  })
  .strict();
export type FormField = z.infer<typeof FieldSchema>;

export const StepSchema = z.object({ title: z.string().trim().max(120).default(""), fields: z.array(FieldSchema).max(MAX_FIELDS) }).strict();
export type FormStep = z.infer<typeof StepSchema>;

export const DefinitionSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    intro: z.string().trim().max(2000).default(""),
    submit_label: z.string().trim().max(60).default(""),
    steps: z.array(StepSchema).min(1).max(MAX_STEPS),
  })
  .strict()
  .superRefine((d, ctx) => {
    for (const issue of definitionIssues(d.steps)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue, path: ["steps"] });
  });
export type FormDefinition = z.infer<typeof DefinitionSchema>;

/* ---------- settings ---------- */

/**
 * Where the visitor may be sent afterwards: an https address or a path on this
 * site. No other schemes, credentials, protocol-relative or backslash tricks.
 */
export function safeRedirect(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v || v.length > 500 || /[\u0000- \u007f\\]/.test(v)) return null;
  if (v.startsWith("/")) return v.startsWith("//") ? null : v;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const Id = z.string().trim().min(1).max(100);

export const SettingsSchema = z
  .object({
    thanks: z.string().trim().max(1000).default(""),
    redirect_url: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .default(null)
      .refine((v) => !v || safeRedirect(v) !== null, "Use an https address or a path that starts with /"),
    notify: z.boolean().default(true),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
    actions: z
      .object({
        /** Offer a time to book once the form is sent (booking type slug). */
        booking_type: z.string().trim().max(80).nullable().default(null),
        ticket: z.object({ priority: z.enum(["low", "normal", "high", "urgent"]).default("normal") }).strict().nullable().default(null),
        task: z.object({ due_days: z.number().int().min(0).max(90).default(1), assignee_id: Id.nullable().default(null) }).strict().nullable().default(null),
        sequence_id: Id.nullable().default(null),
        deal: z.object({ pipeline_id: Id.nullable().default(null), stage_id: Id.nullable().default(null) }).strict().nullable().default(null),
      })
      .strict()
      .prefault({}),
  })
  .strict();
export type FormSettings = z.infer<typeof SettingsSchema>;

export const FormInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/, "Use letters, numbers and dashes").optional(),
    definition: DefinitionSchema,
    settings: SettingsSchema.prefault({}),
    status: z.enum(FORM_STATUSES).default("draft"),
  })
  .strict();
export type FormInput = z.infer<typeof FormInputSchema>;

export const FormPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    definition: DefinitionSchema.optional(),
    settings: SettingsSchema.optional(),
    status: z.enum(FORM_STATUSES).optional(),
  })
  .strict();
export type FormPatch = z.infer<typeof FormPatchSchema>;

export interface FormStats {
  views: number;
  starts: number;
  submissions: number;
  /** submissions / views, 0 to 100 with one decimal; null until there is a view. */
  conversion_pct: number | null;
}

export function conversion(views: number, submissions: number): number | null {
  if (views <= 0) return null;
  return Math.min(100, Math.round((submissions / views) * 1000) / 10);
}

export interface FormDTO {
  id: string;
  name: string;
  slug: string;
  status: FormStatus;
  definition: FormDefinition;
  settings: FormSettings;
  stats: FormStats;
  created_at: string;
  updated_at: string;
}

/** Everything the public page needs and nothing else (no actions, tags or ids). */
export interface PublicForm {
  slug: string;
  definition: FormDefinition;
}

export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;

export interface FileAnswer {
  attachment_id: string;
  name: string;
}

export interface SubmissionDTO {
  id: string;
  form_id: string;
  contact_id: string | null;
  contact_name: string | null;
  contact_created: boolean;
  email: string | null;
  answers: Answers;
  files: Record<string, FileAnswer>;
  utm: Record<string, string>;
  status: SubmissionStatus;
  actions_status: string;
  result: Record<string, { state: string; id?: string | null }>;
  created_at: string;
}

/* ---------- validation ---------- */

export const FIELD_ERRORS = ["required", "email", "phone", "number", "range", "choice", "date", "too_long", "file"] as const;
export type FieldErrorCode = (typeof FIELD_ERRORS)[number];

export interface Validated {
  ok: boolean;
  answers: Answers;
  errors: Record<string, FieldErrorCode>;
}

export function cleanParams(def: FormDefinition, raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const p of wantedParams(def)) {
    const v = Object.prototype.hasOwnProperty.call(src, p) ? src[p] : undefined;
    if (typeof v === "string" && v.trim()) out[p] = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  }
  return out;
}

/* ---------- contact details ---------- */

export interface ContactFacts {
  email: string | null;
  phone: string | null;
  full_name: string | null;
  company: string | null;
  role: string | null;
}

export function contactFacts(def: FormDefinition, answers: Answers): ContactFacts {
  const out: ContactFacts = { email: null, phone: null, full_name: null, company: null, role: null };
  for (const f of def.steps.flatMap((s) => s.fields)) {
    const v = answers[f.key];
    if (typeof v !== "string" || !v) continue;
    if (f.type === "email" && !out.email) out.email = v;
    else if (f.type === "phone" && !out.phone) out.phone = v;
    else if (f.contact_role && !out[f.contact_role]) out[f.contact_role] = v.slice(0, 200);
  }
  return out;
}

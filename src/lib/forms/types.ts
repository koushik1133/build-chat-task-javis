import { z } from "zod";

/**
 * Forms: definition schema, conditional visibility and answer validation.
 * Pure and client-safe: the public page, the builder preview and the submit
 * route all use the same functions, so what the visitor sees is what the
 * server enforces.
 */

export const FIELD_TYPES = ["text", "textarea", "email", "phone", "number", "choice", "multi", "date", "file", "consent", "hidden"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FORM_STATUSES = ["draft", "published", "archived"] as const;
export type FormStatus = (typeof FORM_STATUSES)[number];

export const SUBMISSION_STATUSES = ["new", "reviewed", "spam"] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

/** What a text field fills in on a new contact. */
export const CONTACT_ROLES = ["full_name", "company", "role"] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];

export const CONDITION_OPS = ["is", "is_not", "contains", "answered", "not_answered"] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

export const CONSENT_FIELD_PURPOSES = ["marketing_email", "marketing_sms", "marketing_voice", "terms"] as const;
export type ConsentFieldPurpose = (typeof CONSENT_FIELD_PURPOSES)[number];

export const MAX_STEPS = 10;
export const MAX_FIELDS = 50;
export const MAX_FILES = 5;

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

/** Structural problems a plain schema cannot express: duplicate keys, options, backward-only conditions. */
export function definitionIssues(steps: ReadonlyArray<FormStep>): string[] {
  const issues: string[] = [];
  const seen = new Map<string, FormField>();
  let total = 0;
  let files = 0;
  for (const step of steps) {
    for (const f of step.fields) {
      total++;
      if (f.type === "file") files++;
      if (seen.has(f.key)) issues.push(`Two fields use the key "${f.key}"`);
      if ((f.type === "choice" || f.type === "multi") && f.options.length === 0) issues.push(`"${f.label}" needs at least one option`);
      if (new Set(f.options).size !== f.options.length) issues.push(`"${f.label}" has the same option twice`);
      if (f.type === "consent" && !f.purpose) issues.push(`"${f.label}" needs a consent purpose`);
      if (f.type === "hidden" && !f.param) issues.push(`"${f.label}" needs a link parameter`);
      if (f.min !== null && f.max !== null && f.min > f.max) issues.push(`"${f.label}" has a minimum above its maximum`);
      if (f.show_if) {
        // Only earlier questions, so conditions can never form a loop.
        const target = seen.get(f.show_if.field);
        if (!target) issues.push(`"${f.label}" can only depend on an earlier question`);
        else if (target.type === "file" || target.type === "hidden") issues.push(`"${f.label}" cannot depend on "${target.label}"`);
      }
      seen.set(f.key, f);
    }
  }
  if (total === 0) issues.push("Add at least one question");
  if (total > MAX_FIELDS) issues.push(`A form can have ${MAX_FIELDS} fields at most`);
  if (files > MAX_FILES) issues.push(`A form can have ${MAX_FILES} file questions at most`);
  return issues;
}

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
      .default({}),
  })
  .strict();
export type FormSettings = z.infer<typeof SettingsSchema>;

export const FormInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/, "Use letters, numbers and dashes").optional(),
    definition: DefinitionSchema,
    settings: SettingsSchema.default({}),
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

/* ---------- visibility ---------- */

function answered(v: AnswerValue | undefined): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.length > 0;
  return String(v).trim() !== "";
}

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();

export function conditionMet(c: Condition, answers: Answers): boolean {
  const v = answers[c.field];
  const want = norm(c.value);
  switch (c.op) {
    case "answered":
      return answered(v);
    case "not_answered":
      return !answered(v);
    case "is":
      return Array.isArray(v) ? v.some((x) => norm(x) === want) : answered(v) && norm(typeof v === "boolean" ? (v ? "yes" : "no") : v) === want;
    case "is_not":
      return Array.isArray(v) ? !v.some((x) => norm(x) === want) : norm(typeof v === "boolean" ? (v ? "yes" : "no") : v) !== want;
    case "contains":
      return want !== "" && (Array.isArray(v) ? v.some((x) => norm(x).includes(want)) : norm(v).includes(want));
  }
}

/** Keys of the fields shown for these answers. A hidden question counts as unanswered for later conditions. */
export function visibleKeys(def: FormDefinition, answers: Answers): Set<string> {
  const shown = new Set<string>();
  const effective: Answers = {};
  for (const step of def.steps) {
    for (const f of step.fields) {
      if (f.show_if && !conditionMet(f.show_if, effective)) continue;
      shown.add(f.key);
      if (answers[f.key] !== undefined) effective[f.key] = answers[f.key];
    }
  }
  return shown;
}

/** Indexes of steps with something to show. */
export function visibleSteps(def: FormDefinition, answers: Answers): number[] {
  const shown = visibleKeys(def, answers);
  return def.steps.flatMap((s, i) => (s.fields.some((f) => f.type !== "hidden" && shown.has(f.key)) ? [i] : []));
}

/* ---------- validation ---------- */

export const FIELD_ERRORS = ["required", "email", "phone", "number", "range", "choice", "date", "too_long", "file"] as const;
export type FieldErrorCode = (typeof FIELD_ERRORS)[number];

export interface Validated {
  ok: boolean;
  answers: Answers;
  errors: Record<string, FieldErrorCode>;
}

const EMAIL_RE = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]{2,}$/;

export function normalisePhone(raw: string): string {
  const t = raw.trim();
  const digits = t.replace(/\D/g, "");
  return t.startsWith("+") ? `+${digits}` : t.startsWith("00") ? `+${digits.slice(2)}` : digits;
}

function isRealDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * Check raw answers against the definition. Unknown keys, hidden fields and
 * answers to questions the visitor could not see are dropped. `fileKeys` are
 * the file questions that arrived with an upload.
 */
export function validateAnswers(def: FormDefinition, raw: Record<string, unknown>, fileKeys: ReadonlySet<string> = new Set(), only?: ReadonlySet<string>): Validated {
  const errors: Record<string, FieldErrorCode> = {};
  const out: Answers = {};
  const shown: Answers = {};
  for (const step of def.steps) {
    for (const f of step.fields) {
      if (f.type === "hidden") continue;
      if (f.show_if && !conditionMet(f.show_if, shown)) continue;
      const check = !only || only.has(f.key);
      const r = checkField(f, raw[f.key], fileKeys.has(f.key));
      if (r.error && check) errors[f.key] = r.error;
      if (r.value !== undefined) {
        out[f.key] = r.value;
        shown[f.key] = r.value;
      }
    }
  }
  return { ok: Object.keys(errors).length === 0, answers: out, errors };
}

function checkField(f: FormField, raw: unknown, hasFile: boolean): { value?: AnswerValue; error?: FieldErrorCode } {
  const need = (empty: boolean) => (empty && f.required ? ("required" as const) : undefined);
  if (f.type === "file") return { error: need(!hasFile) };
  if (f.type === "consent") {
    const yes = raw === true || raw === "true" || raw === "on" || raw === "1";
    return yes ? { value: true } : { value: false, error: need(true) };
  }
  if (f.type === "multi") {
    const arr = (Array.isArray(raw) ? raw : typeof raw === "string" && raw ? [raw] : []).filter((x): x is string => typeof x === "string" && x.trim() !== "");
    const picked = [...new Set(arr.map((x) => x.trim()))];
    if (picked.length === 0) return { error: need(true) };
    return picked.every((p) => f.options.includes(p)) ? { value: picked } : { error: "choice" };
  }
  if (raw !== undefined && raw !== null && typeof raw !== "string" && typeof raw !== "number") return { error: "required" };
  const text = String(raw ?? "").replace(/\u0000/g, "").trim();
  if (!text) return { error: need(true) };
  if (text.length > (f.type === "textarea" ? 5000 : 500)) return { error: "too_long" };
  switch (f.type) {
    case "email":
      return text.length <= 254 && EMAIL_RE.test(text) ? { value: text.toLowerCase() } : { error: "email" };
    case "phone": {
      const p = normalisePhone(text);
      const digits = p.replace(/\D/g, "").length;
      return digits >= 6 && digits <= 15 && /^[+\d\s().-]+$/.test(text) ? { value: p } : { error: "phone" };
    }
    case "number": {
      const n = Number(text);
      if (!Number.isFinite(n)) return { error: "number" };
      if ((f.min !== null && n < f.min) || (f.max !== null && n > f.max)) return { error: "range" };
      return { value: n };
    }
    case "choice":
      return f.options.includes(text) ? { value: text } : { error: "choice" };
    case "date":
      return isRealDate(text) ? { value: text } : { error: "date" };
    default:
      return { value: text };
  }
}

/** Captured link parameters: only the ones the form asks for plus the usual campaign set, trimmed. */
export const DEFAULT_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

export function wantedParams(def: FormDefinition): string[] {
  const own = def.steps.flatMap((s) => s.fields).filter((f) => f.type === "hidden" && f.param).map((f) => f.param as string);
  return [...new Set([...DEFAULT_PARAMS, ...own])];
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

export function answerText(v: AnswerValue | undefined): string {
  if (v === undefined) return "";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

export function embedSnippet(origin: string, org: string, slug: string, title: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<iframe src="${esc(`${origin}/f/${encodeURIComponent(org)}/${encodeURIComponent(slug)}?embed=1`)}" title="${esc(title)}" style="width:100%;min-height:640px;border:0" loading="lazy"></iframe>`;
}

/** Starter definition for a new form. */
export function starterDefinition(title = "Contact us"): FormDefinition {
  const base = { help: "", options: [], min: null, max: null, purpose: null, param: null, contact_role: null, show_if: null };
  return {
    title,
    intro: "",
    submit_label: "",
    steps: [
      {
        title: "",
        fields: [
          { ...base, key: "full_name", type: "text", label: "Your name", required: true, contact_role: "full_name" },
          { ...base, key: "email", type: "email", label: "Email", required: true },
          { ...base, key: "phone", type: "phone", label: "Phone", required: false },
          { ...base, key: "message", type: "textarea", label: "How can we help?", required: false },
          { ...base, key: "marketing", type: "consent", label: "Send me news and offers by email", required: false, purpose: "marketing_email" },
        ],
      },
    ],
  };
}

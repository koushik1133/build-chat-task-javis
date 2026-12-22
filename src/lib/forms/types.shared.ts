/**
 * The part of `./types` that screens import. No zod here, so it stays out of browser bundles; `./types` re-exports
 * all of it, so server code is unchanged.
 */
import type { FormStep, FormField, AnswerValue, Condition, Answers, FormDefinition, FormSettings, Validated, FieldErrorCode } from "./types";

export const FIELD_TYPES = ["text", "textarea", "email", "phone", "number", "choice", "multi", "date", "file", "consent", "hidden"] as const;
export const SUBMISSION_STATUSES = ["new", "reviewed", "spam"] as const;
export const CONDITION_OPS = ["is", "is_not", "contains", "answered", "not_answered"] as const;
export const MAX_STEPS = 10;
export const MAX_FIELDS = 50;
export const MAX_FILES = 5;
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

/** A new form's settings: what `SettingsSchema.parse({})` gives, written out so the builder needs no zod. */
export function blankFormSettings(): FormSettings {
  return { thanks: "", redirect_url: null, notify: true, tags: [], actions: { booking_type: null, ticket: null, task: null, sequence_id: null, deal: null } };
}

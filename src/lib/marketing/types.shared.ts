/**
 * The part of `./types` that screens import. No zod here, so it stays out of browser bundles; `./types` re-exports
 * all of it, so server code is unchanged.
 */
import type { AudienceDefinition, SequenceStep, SequenceTriggerConfig } from "./types";

export const CAMPAIGN_STATUSES = ["draft", "scheduled", "sending", "sent", "paused", "cancelled"] as const;
export const RECIPIENT_STATUSES = ["queued", "skipped_no_consent", "sent", "delivered", "bounced", "failed", "unsubscribed"] as const;
export const TEMPLATE_CATEGORIES = ["general", "newsletter", "promotion", "onboarding", "announcement", "sms"] as const;
export const LIFECYCLES = ["lead", "prospect", "customer", "churned", "donor", "patient", "student"] as const;
/** Merge fields available in subjects and bodies. */
export const MERGE_FIELDS = [
  { key: "first_name", label: "First name" },
  { key: "full_name", label: "Full name" },
  { key: "company", label: "Company" },
  { key: "email", label: "Email" },
  { key: "org_name", label: "Your business name" },
  { key: "unsubscribe_url", label: "Unsubscribe link (required in email)" },
] as const;
/** Human summary of a definition for list rows. */
export function describeAudience(def: AudienceDefinition): string {
  const parts: string[] = [];
  if (def.lifecycle?.length) parts.push(`lifecycle: ${def.lifecycle.join(", ")}`);
  if (def.tags?.length) parts.push(`tags: ${def.tags.join(", ")}`);
  if (def.q) parts.push(`matches "${def.q}"`);
  if (def.has_email) parts.push("has email");
  if (def.has_phone) parts.push("has phone");
  if (def.last_activity_days) parts.push(`active in last ${def.last_activity_days}d`);
  if (def.consent_purpose) parts.push(`consented: ${def.consent_purpose.replace("marketing_", "")}`);
  if (def.record_type) parts.push(`record ${def.record_type}${def.stage ? ` @ ${def.stage}` : ""}`);
  return parts.length ? parts.join(" · ") : "All contacts";
}

/* ─── Readers for stored JSON, for screens ─────────────────────────────────
 * Same answers as `parseAudienceDefinition`, `parseSteps` and `parseTriggerConfig` in `./types`, which the server
 * keeps using. They are written out here so the browser does not need zod; `__tests__/browser-readers.test.ts`
 * holds the two to the same results. Anything a screen sends back is validated again by the route.
 */
const BAD = Symbol("bad");
type Read = (v: unknown) => unknown;

const text = (max: number): Read => (v) => (typeof v === "string" && v.length <= max ? v : BAD);
const trimmed = (max: number, min = 0): Read => (v) => (typeof v === "string" && v.trim().length >= min && v.trim().length <= max ? v.trim() : BAD);
const bool: Read = (v) => (typeof v === "boolean" ? v : BAD);
const oneOf = (values: readonly string[]): Read => (v) => (typeof v === "string" && values.includes(v) ? v : BAD);
const number = (min: number, max: number, integer = false): Read => (v) => (typeof v === "number" && v >= min && v <= max && (!integer || Number.isInteger(v)) ? v : BAD);
const nullable = (read: Read): Read => (v) => (v === null ? null : read(v));
const list = (read: Read, max: number): Read => (v) => {
  if (!Array.isArray(v) || v.length > max) return BAD;
  const out = v.map(read);
  return out.includes(BAD) ? BAD : out;
};

/** A strict object: an unknown key or one bad value rejects the whole thing. */
function object(v: unknown, fields: Record<string, Read>, required: readonly string[] = []): Record<string, unknown> | typeof BAD {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return BAD;
  const input = v as Record<string, unknown>;
  if (Object.keys(input).some((k) => !Object.prototype.hasOwnProperty.call(fields, k)) || required.some((k) => !(k in input))) return BAD;
  const out: Record<string, unknown> = {};
  for (const [k, read] of Object.entries(fields)) {
    if (!(k in input)) continue;
    const got = read(input[k]);
    if (got === BAD) return BAD;
    out[k] = got;
  }
  return out;
}

function readJson(raw: string | null | undefined): unknown {
  if (!raw) return BAD;
  try {
    return JSON.parse(raw);
  } catch {
    return BAD;
  }
}

export const AUDIENCE_FIELDS: Record<string, Read> = {
  lifecycle: list(oneOf(LIFECYCLES), 10),
  tags: list(trimmed(60, 1), 20),
  q: trimmed(120),
  consent_purpose: oneOf(["marketing_email", "marketing_sms", "marketing_voice"]),
  has_email: bool,
  has_phone: bool,
  last_activity_days: number(1, 3650, true),
  record_type: trimmed(80),
  stage: trimmed(80),
};

export const STEP_FIELDS: Record<string, Read> = {
  delay_hours: number(0, 24 * 365),
  channel: oneOf(["email", "sms"]),
  template_id: nullable(text(80)),
  subject: nullable(text(300)),
  body_md: nullable(text(50_000)),
};

export const TRIGGER_FIELDS: Record<string, Read> = {
  audience_id: nullable(text(80)),
  event_type: nullable(text(80)),
};

export function readAudienceDefinition(raw: string | null | undefined): AudienceDefinition {
  const got = object(readJson(raw), AUDIENCE_FIELDS);
  return got === BAD ? {} : (got as AudienceDefinition);
}

export function readSteps(raw: string | null | undefined): SequenceStep[] {
  const value = readJson(raw);
  if (!Array.isArray(value)) return [];
  const steps = value.map((s) => object(s, STEP_FIELDS, ["delay_hours", "channel"]));
  return steps.includes(BAD) ? [] : (steps as unknown as SequenceStep[]);
}

export function readTriggerConfig(raw: string | null | undefined): SequenceTriggerConfig {
  const got = object(readJson(raw), TRIGGER_FIELDS);
  return got === BAD ? {} : (got as SequenceTriggerConfig);
}

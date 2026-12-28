/**
 * What a website enquiry says, read out of the free-form fields a visitor's form posted.
 *
 * `site_leads.data` is whatever the form sent (bounded strings by key). Forms name their fields differently
 * ("phone", "mobile", "Tel", "your-number"), so each wanted field accepts a list of likely names. Pure: no database.
 */

export interface LeadFields {
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  message: string | null;
  source: string | null;
  /** Everything else the form asked, as label and value, for the lead's detail view. */
  extra: Array<{ label: string; value: string }>;
}

const NAME_KEYS = ["name", "full_name", "fullname", "your_name", "your-name", "contact_name", "customer_name", "first_name"];
const EMAIL_KEYS = ["email", "e-mail", "email_address", "your_email", "your-email", "mail"];
const PHONE_KEYS = ["phone", "phone_number", "telephone", "tel", "mobile", "mobile_number", "cell", "cellphone", "whatsapp", "your_phone", "your-phone", "your-number", "contact_number"];
const COMPANY_KEYS = ["company", "company_name", "business", "business_name", "organisation", "organization", "employer"];
const MESSAGE_KEYS = ["message", "enquiry", "inquiry", "comments", "comment", "details", "notes", "note", "question", "how_can_we_help", "your_message", "your-message", "description"];
const SOURCE_KEYS = ["source", "origin", "channel", "utm_source", "campaign"];
const LAST_NAME_KEYS = ["last_name", "lastname", "surname", "family_name"];

const norm = (k: string) => k.toLowerCase().replace(/[\s.]+/g, "_");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A phone number a person could ring or text: digits with the usual separators, at least 6 digits. */
export function cleanPhone(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = v.trim().slice(0, 40);
  const digits = t.replace(/\D/g, "");
  if (digits.length < 6 || digits.length > 15 || !/^[+\d\s().-]+$/.test(t)) return null;
  return t;
}

/** The dialable form of a phone number for tel: and sms: links (digits and a leading plus only). */
export function dialable(phone: string): string {
  const plus = phone.trim().startsWith("+") ? "+" : "";
  return plus + phone.replace(/\D/g, "");
}

export function parseLeadData(raw: string | Record<string, unknown> | null | undefined): LeadFields {
  let data: Record<string, unknown> = {};
  if (typeof raw === "string") {
    try {
      const p: unknown = JSON.parse(raw);
      if (p && typeof p === "object" && !Array.isArray(p)) data = p as Record<string, unknown>;
    } catch {
      /* unreadable: show an empty enquiry rather than failing the list */
    }
  } else if (raw && typeof raw === "object") {
    data = raw;
  }

  const byKey = new Map<string, { key: string; value: string }>();
  for (const [key, v] of Object.entries(data)) {
    if (v === null || v === undefined) continue;
    const value = (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)).trim();
    if (value) byKey.set(norm(key), { key, value });
  }
  const used = new Set<string>();
  const pick = (keys: string[], ok: (v: string) => boolean = () => true): string | null => {
    for (const k of keys) {
      const hit = byKey.get(norm(k));
      if (hit && ok(hit.value)) {
        used.add(norm(hit.key));
        return hit.value;
      }
    }
    return null;
  };

  let name = pick(NAME_KEYS);
  const last = pick(LAST_NAME_KEYS);
  if (name && last && !name.toLowerCase().includes(last.toLowerCase())) name = `${name} ${last}`;
  else if (!name && last) name = last;
  const email = pick(EMAIL_KEYS, (v) => EMAIL_RE.test(v))?.toLowerCase() ?? null;
  const phone = cleanPhone(pick(PHONE_KEYS, (v) => cleanPhone(v) !== null));
  const company = pick(COMPANY_KEYS);
  const message = pick(MESSAGE_KEYS);
  const source = pick(SOURCE_KEYS);

  const extra: LeadFields["extra"] = [];
  for (const [k, hit] of byKey) {
    if (used.has(k) || k.startsWith("_")) continue;
    extra.push({ label: hit.key.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase()).slice(0, 60), value: hit.value.slice(0, 500) });
    if (extra.length >= 12) break;
  }
  return { name, email, phone, company, message, source, extra };
}

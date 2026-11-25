import { z } from "zod";
import { minorDigitsFor, storedMinor } from "@/lib/money/minor";
import { getOrgSettings } from "@/lib/org-settings";
import { query, queryOne } from "@/lib/dsql";
import { DEFAULT_THANK_YOU, RECEIPT_COUNTRIES, type ReceiptCountry, type ThankYouTemplates } from "./pure";

/** Per-org fundraising settings: receipt identity and wording, fee estimate, Gift Aid, thank-you templates. */

export interface FundSettings {
  receipt_country: ReceiptCountry;
  legal_name: string | null;
  registration_number: string | null;
  tax_id: string | null;
  registration_valid_until: string | null;
  address: string | null;
  signatory_name: string | null;
  receipt_prefix: string;
  legal_text: string | null;
  fee_pct_bp: number;
  fee_fixed_minor: number;
  gift_aid_enabled: boolean;
  hmrc_charity_ref: string | null;
  annual_receipts: boolean;
  per_gift_receipts: boolean;
  thank_you: ThankYouTemplates;
  configured: boolean;
}

interface Row {
  amount_scale: number | null;
  receipt_country: string;
  legal_name: string | null;
  registration_number: string | null;
  tax_id: string | null;
  registration_valid_until: string | null;
  address: string | null;
  signatory_name: string | null;
  receipt_prefix: string;
  legal_text: string | null;
  fee_pct_bp: number;
  fee_fixed_minor: number;
  gift_aid_enabled: boolean;
  hmrc_charity_ref: string | null;
  annual_receipts: boolean;
  per_gift_receipts: boolean;
  thank_you_json: string | null;
}

export const DEFAULT_SETTINGS: FundSettings = {
  receipt_country: "OTHER",
  legal_name: null,
  registration_number: null,
  tax_id: null,
  registration_valid_until: null,
  address: null,
  signatory_name: null,
  receipt_prefix: "RCPT",
  legal_text: null,
  fee_pct_bp: 290,
  fee_fixed_minor: 30,
  gift_aid_enabled: false,
  hmrc_charity_ref: null,
  annual_receipts: true,
  per_gift_receipts: true,
  thank_you: DEFAULT_THANK_YOU,
  configured: false,
};

function parseTemplates(raw: string | null): ThankYouTemplates {
  if (!raw) return DEFAULT_THANK_YOU;
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof ThankYouTemplates, { subject?: unknown; body?: unknown }>>;
    const pick = (k: keyof ThankYouTemplates) => ({
      subject: typeof v[k]?.subject === "string" && v[k]?.subject ? String(v[k]?.subject) : DEFAULT_THANK_YOU[k].subject,
      body: typeof v[k]?.body === "string" && v[k]?.body ? String(v[k]?.body) : DEFAULT_THANK_YOU[k].body,
    });
    return { one_time: pick("one_time"), recurring: pick("recurring"), tribute: pick("tribute") };
  } catch {
    return DEFAULT_THANK_YOU;
  }
}

const COLS = "receipt_country, legal_name, registration_number, tax_id, registration_valid_until, address, signatory_name, receipt_prefix, legal_text, fee_pct_bp, fee_fixed_minor, gift_aid_enabled, hmrc_charity_ref, annual_receipts, per_gift_receipts, thank_you_json, amount_scale";

export async function getFundSettings(dataId: string): Promise<FundSettings> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM fund_settings WHERE user_id = $1`, [dataId]);
  if (!r) return DEFAULT_SETTINGS;
  return {
    receipt_country: (RECEIPT_COUNTRIES as readonly string[]).includes(r.receipt_country) ? (r.receipt_country as ReceiptCountry) : "OTHER",
    legal_name: r.legal_name,
    registration_number: r.registration_number,
    tax_id: r.tax_id,
    registration_valid_until: r.registration_valid_until,
    address: r.address,
    signatory_name: r.signatory_name,
    receipt_prefix: r.receipt_prefix || "RCPT",
    legal_text: r.legal_text,
    fee_pct_bp: Number(r.fee_pct_bp),
    fee_fixed_minor: r.amount_scale === null ? storedMinor(Number(r.fee_fixed_minor), (await getOrgSettings(dataId).catch(() => null))?.currency ?? null, null) : Number(r.fee_fixed_minor),
    gift_aid_enabled: Boolean(r.gift_aid_enabled),
    hmrc_charity_ref: r.hmrc_charity_ref,
    annual_receipts: Boolean(r.annual_receipts),
    per_gift_receipts: Boolean(r.per_gift_receipts),
    thank_you: parseTemplates(r.thank_you_json),
    configured: true,
  };
}

const Tpl = z.object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000) }).strict();
const opt = (max: number) => z.string().trim().max(max).nullable().optional();

export const SettingsInputSchema = z
  .object({
    receipt_country: z.enum(RECEIPT_COUNTRIES).optional(),
    legal_name: opt(200),
    registration_number: opt(100),
    tax_id: opt(60),
    registration_valid_until: opt(40),
    address: opt(500),
    signatory_name: opt(120),
    receipt_prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,10}$/).optional(),
    legal_text: opt(3000),
    fee_pct_bp: z.number().int().min(0).max(2000).optional(),
    fee_fixed_minor: z.number().int().min(0).max(10_000).optional(),
    gift_aid_enabled: z.boolean().optional(),
    hmrc_charity_ref: opt(40),
    annual_receipts: z.boolean().optional(),
    per_gift_receipts: z.boolean().optional(),
    thank_you: z.object({ one_time: Tpl.optional(), recurring: Tpl.optional(), tribute: Tpl.optional() }).strict().optional(),
  })
  .strict();
export type SettingsInput = z.infer<typeof SettingsInputSchema>;

export async function saveFundSettings(dataId: string, input: SettingsInput): Promise<FundSettings> {
  const cur = await getFundSettings(dataId);
  const thank = { ...cur.thank_you, ...(input.thank_you ?? {}) };
  const next = {
    ...cur,
    ...Object.fromEntries(Object.entries(input).filter(([k, v]) => v !== undefined && k !== "thank_you")),
  } as FundSettings;
  const empty = (v: string | null) => (v && v.trim() ? v.trim() : null);
  await query(
    `INSERT INTO fund_settings (user_id, receipt_country, legal_name, registration_number, tax_id, registration_valid_until, address, signatory_name, receipt_prefix, legal_text,
       fee_pct_bp, fee_fixed_minor, gift_aid_enabled, hmrc_charity_ref, annual_receipts, per_gift_receipts, thank_you_json, created_at, updated_at, amount_scale)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NOW(), NOW(), $18)
     ON CONFLICT (user_id) DO UPDATE SET receipt_country = EXCLUDED.receipt_country, legal_name = EXCLUDED.legal_name, registration_number = EXCLUDED.registration_number,
       tax_id = EXCLUDED.tax_id, registration_valid_until = EXCLUDED.registration_valid_until, address = EXCLUDED.address, signatory_name = EXCLUDED.signatory_name,
       receipt_prefix = EXCLUDED.receipt_prefix, legal_text = EXCLUDED.legal_text, fee_pct_bp = EXCLUDED.fee_pct_bp, fee_fixed_minor = EXCLUDED.fee_fixed_minor,
       gift_aid_enabled = EXCLUDED.gift_aid_enabled, hmrc_charity_ref = EXCLUDED.hmrc_charity_ref, annual_receipts = EXCLUDED.annual_receipts,
       per_gift_receipts = EXCLUDED.per_gift_receipts, thank_you_json = EXCLUDED.thank_you_json, amount_scale = EXCLUDED.amount_scale, updated_at = NOW()`,
    [
      dataId,
      next.receipt_country,
      empty(next.legal_name),
      empty(next.registration_number),
      empty(next.tax_id),
      empty(next.registration_valid_until),
      empty(next.address),
      empty(next.signatory_name),
      next.receipt_prefix,
      empty(next.legal_text),
      next.fee_pct_bp,
      next.fee_fixed_minor,
      next.gift_aid_enabled,
      empty(next.hmrc_charity_ref),
      next.annual_receipts,
      next.per_gift_receipts,
      JSON.stringify(thank),
      minorDigitsFor((await getOrgSettings(dataId).catch(() => null))?.currency ?? "USD"),
    ]
  );
  return getFundSettings(dataId);
}

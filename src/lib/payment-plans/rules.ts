import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import type { LineItem } from "@/lib/money/items";
import { PayFlexError } from "./errors";
import { DEPOSIT_MODES, RULE_TARGETS, depositAmount, type DepositMode, type RuleTarget } from "./pure";

/** Deposit and card-on-file rules per booking type, quote and service (a pricebook item). */

export interface PaymentRule {
  id: string;
  target_kind: RuleTarget;
  target_id: string;
  deposit_mode: DepositMode;
  percent_bp: number | null;
  amount_minor: number | null;
  refundable: boolean;
  cutoff_hours: number;
  hold_minutes: number;
  card_on_file: boolean;
  max_charge_minor: number | null;
}
interface Row extends Omit<PaymentRule, "percent_bp" | "amount_minor" | "max_charge_minor"> {
  percent_bp: number | string | null;
  amount_minor: number | string | null;
  max_charge_minor: number | string | null;
}
const COLS = "id, target_kind, target_id, deposit_mode, percent_bp, amount_minor, refundable, cutoff_hours, hold_minutes, card_on_file, max_charge_minor";
const num = (v: number | string | null): number | null => (v === null || v === undefined ? null : Number(v));
const toRule = (r: Row): PaymentRule => ({
  ...r,
  percent_bp: num(r.percent_bp), amount_minor: num(r.amount_minor), max_charge_minor: num(r.max_charge_minor),
  refundable: Boolean(r.refundable), card_on_file: Boolean(r.card_on_file), cutoff_hours: Number(r.cutoff_hours), hold_minutes: Number(r.hold_minutes),
});

export const PaymentRuleSchema = z
  .object({
    target_kind: z.enum(RULE_TARGETS),
    target_id: z.string().min(1).max(100),
    deposit_mode: z.enum(DEPOSIT_MODES),
    percent_bp: z.number().int().min(1).max(10_000).nullable().optional(),
    amount_minor: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
    refundable: z.boolean().default(true),
    cutoff_hours: z.number().int().min(0).max(24 * 60).default(24),
    /** Minutes a booking is kept while its deposit is unpaid. */
    hold_minutes: z.number().int().min(10).max(7 * 24 * 60).default(60),
    card_on_file: z.boolean().default(false),
    max_charge_minor: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
  })
  .strict()
  .refine((v) => v.deposit_mode !== "percent" || Boolean(v.percent_bp), { path: ["percent_bp"], message: "Enter the percentage" })
  .refine((v) => v.deposit_mode !== "fixed" || Boolean(v.amount_minor), { path: ["amount_minor"], message: "Enter the amount" })
  .refine((v) => !v.card_on_file || Boolean(v.max_charge_minor), { path: ["max_charge_minor"], message: "Enter the most you may charge" })
  .refine((v) => !v.card_on_file || v.target_kind === "booking_type", { path: ["card_on_file"], message: "Cards on file are for booking types" });
export type PaymentRuleInput = z.infer<typeof PaymentRuleSchema>;

const TARGET_SQL: Record<RuleTarget, string> = {
  booking_type: `SELECT id FROM booking_types WHERE id = $1 AND user_id = $2`,
  quote: `SELECT id FROM quotes WHERE id = $1 AND user_id = $2`,
  service: `SELECT id FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
};

export async function saveRule(dataId: string, input: PaymentRuleInput): Promise<PaymentRule> {
  const owned = await queryOne(TARGET_SQL[input.target_kind], [input.target_id, dataId]);
  if (!owned) throw new PayFlexError("not_found", "That item was not found", 404);
  await query(
    `INSERT INTO payment_rules (id, user_id, target_kind, target_id, deposit_mode, percent_bp, amount_minor, refundable, cutoff_hours, hold_minutes, card_on_file, max_charge_minor)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (user_id, target_kind, target_id) DO UPDATE SET deposit_mode = $5, percent_bp = $6, amount_minor = $7, refundable = $8, cutoff_hours = $9, hold_minutes = $10,
       card_on_file = $11, max_charge_minor = $12, updated_at = NOW()`,
    [
      randomUUID(), dataId, input.target_kind, input.target_id, input.deposit_mode,
      input.deposit_mode === "percent" ? input.percent_bp ?? null : null, input.deposit_mode === "fixed" ? input.amount_minor ?? null : null,
      input.refundable, input.cutoff_hours, input.hold_minutes, input.card_on_file, input.card_on_file ? input.max_charge_minor ?? null : null,
    ]
  );
  const out = await getRule(dataId, input.target_kind, input.target_id);
  if (!out) throw new Error("Rule vanished after insert");
  return out;
}

export async function getRule(dataId: string, kind: RuleTarget, targetId: string): Promise<PaymentRule | null> {
  const r = await queryOne<Row>(`SELECT ${COLS} FROM payment_rules WHERE user_id = $1 AND target_kind = $2 AND target_id = $3`, [dataId, kind, targetId]);
  return r ? toRule(r) : null;
}

export async function listRules(dataId: string, kind?: RuleTarget): Promise<PaymentRule[]> {
  const rows = kind
    ? await query<Row>(`SELECT ${COLS} FROM payment_rules WHERE user_id = $1 AND target_kind = $2 ORDER BY created_at DESC LIMIT 500`, [dataId, kind])
    : await query<Row>(`SELECT ${COLS} FROM payment_rules WHERE user_id = $1 ORDER BY created_at DESC LIMIT 500`, [dataId]);
  return rows.map(toRule);
}

export async function deleteRule(dataId: string, kind: RuleTarget, targetId: string): Promise<boolean> {
  const r = await query<{ id: string }>(`DELETE FROM payment_rules WHERE user_id = $1 AND target_kind = $2 AND target_id = $3 RETURNING id`, [dataId, kind, targetId]);
  return r.length > 0;
}

export interface DepositQuote {
  amount_minor: number;
  currency: string;
  refundable: boolean;
  cutoff_hours: number;
  hold_minutes: number;
}

export interface BookingPaymentTerms {
  deposit: DepositQuote | null;
  /** Most that may be charged to a saved card, when the type asks for one. */
  card_max_minor: number | null;
  currency: string;
}

interface BookingTypePrice { id: string; price_minor: number | string | null; currency: string | null; deposit_minor?: number | string | null }

/** Deposit + card terms of a booking type. A `deposit_minor` saved on the type itself still counts when it has no rule. */
export async function bookingTerms(dataId: string, typeId: string, fallbackCurrency: () => Promise<string>): Promise<BookingPaymentTerms | null> {
  const type = await queryOne<BookingTypePrice>(`SELECT id, price_minor, currency, deposit_minor FROM booking_types WHERE id = $1 AND user_id = $2`, [typeId, dataId]);
  if (!type) return null;
  const rule = await getRule(dataId, "booking_type", typeId);
  const currency = (type.currency ?? (await fallbackCurrency())).toUpperCase();
  const price = num(type.price_minor);
  if (!rule) {
    const legacy = num(type.deposit_minor ?? null) ?? 0;
    return { deposit: legacy > 0 ? { amount_minor: legacy, currency, refundable: true, cutoff_hours: 24, hold_minutes: 60 } : null, card_max_minor: null, currency };
  }
  const amount = depositAmount(rule, price);
  return {
    deposit: amount > 0 ? { amount_minor: amount, currency, refundable: rule.refundable, cutoff_hours: rule.cutoff_hours, hold_minutes: rule.hold_minutes } : null,
    card_max_minor: rule.card_on_file ? rule.max_charge_minor : null,
    currency,
  };
}

/** Deposit a quote asks for: its own rule, else the sum of the rules of the services on it. */
export async function quoteTerms(dataId: string, q: { id: string; currency: string; total_minor: number; items: LineItem[] }): Promise<DepositQuote | null> {
  const own = await getRule(dataId, "quote", q.id);
  if (own) {
    const amount = depositAmount(own, q.total_minor);
    return amount > 0 ? { amount_minor: amount, currency: q.currency, refundable: own.refundable, cutoff_hours: own.cutoff_hours, hold_minutes: own.hold_minutes } : null;
  }
  const ids = [...new Set(q.items.map((i) => i.product_id).filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return null;
  const rows = await query<Row>(`SELECT ${COLS} FROM payment_rules WHERE user_id = $1 AND target_kind = 'service' AND target_id = ANY($2::text[])`, [dataId, ids]);
  const byId = new Map(rows.map((r) => [r.target_id, toRule(r)]));
  let amount = 0;
  let refundable = true;
  let cutoff = 0;
  for (const it of q.items) {
    const rule = it.product_id ? byId.get(it.product_id) : undefined;
    if (!rule) continue;
    const part = depositAmount(rule, Math.round(it.qty * it.unit_minor));
    if (part <= 0) continue;
    amount += part;
    // Several services on one quote: the strictest terms apply to the whole deposit.
    refundable = refundable && rule.refundable;
    cutoff = Math.max(cutoff, rule.cutoff_hours);
  }
  amount = Math.min(amount, q.total_minor);
  return amount > 0 ? { amount_minor: amount, currency: q.currency, refundable, cutoff_hours: cutoff, hold_minutes: 7 * 24 * 60 } : null;
}

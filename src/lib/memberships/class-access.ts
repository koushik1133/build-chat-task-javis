import { randomUUID } from "crypto";
import { z } from "zod";
import { isUndefinedColumn, query, queryOne } from "@/lib/dsql";
import { ACCESS_STATUSES } from "./pure";
import { MembershipError } from "./plans";
import { ACCESS_MODES, OPEN_ACCESS, clampDiscountBp, isAccessMode, parsePlanIds, planCounts, type AccessRule, type PublicAccess } from "@/lib/scheduling/class-access-pure";

/**
 * Class access by membership: which classes need a plan, which are free or cheaper for members.
 * A workspace that has not applied the migration yet reads every class as open.
 */

interface RuleRow {
  booking_type_id: string;
  mode: string;
  plan_ids: string | null;
  discount_bp: number | string | null;
}

export interface AccessRuleDTO extends AccessRule {
  booking_type_id: string;
}

function undefinedTable(err: unknown): boolean {
  const e = err && typeof err === "object" ? (err as { code?: unknown; cause?: { code?: unknown } }) : null;
  return String(e?.code ?? "") === "42P01" || String(e?.cause?.code ?? "") === "42P01" || isUndefinedColumn(err);
}

const toRule = (r: RuleRow): AccessRule => ({ mode: isAccessMode(r.mode) ? r.mode : "open", planIds: parsePlanIds(r.plan_ids), discountBp: clampDiscountBp(r.discount_bp) });

export async function loadAccessRule(dataId: string, bookingTypeId: string): Promise<AccessRule> {
  try {
    const r = await queryOne<RuleRow>(`SELECT booking_type_id, mode, plan_ids, discount_bp FROM class_access_rules WHERE user_id = $1 AND booking_type_id = $2`, [dataId, bookingTypeId]);
    return r ? toRule(r) : OPEN_ACCESS;
  } catch (err) {
    if (undefinedTable(err)) return OPEN_ACCESS;
    throw err;
  }
}

export async function listAccessRules(dataId: string): Promise<AccessRuleDTO[]> {
  try {
    const rows = await query<RuleRow>(`SELECT booking_type_id, mode, plan_ids, discount_bp FROM class_access_rules WHERE user_id = $1 LIMIT 1000`, [dataId]);
    return rows.map((r) => ({ booking_type_id: r.booking_type_id, ...toRule(r) }));
  } catch (err) {
    if (undefinedTable(err)) return [];
    throw err;
  }
}

export const AccessRuleInput = z
  .object({
    mode: z.enum(ACCESS_MODES),
    plan_ids: z.array(z.string().min(1).max(100)).max(50).default([]),
    /** Percent off for members (members_discount), 0 to 100. */
    discount_percent: z.number().min(0).max(100).optional(),
  })
  .strict();
export type AccessRuleInputT = z.infer<typeof AccessRuleInput>;

/** Set the rule of one class (booking type). Every id is checked against the workspace. */
export async function saveAccessRule(dataId: string, bookingTypeId: string, input: AccessRuleInputT, by: string): Promise<AccessRuleDTO> {
  const type = await queryOne<{ id: string }>(`SELECT id FROM booking_types WHERE user_id = $1 AND id = $2`, [dataId, bookingTypeId]);
  if (!type) throw new MembershipError("not_found", "Booking type not found", 404);
  const planIds = [...new Set(input.plan_ids)];
  if (planIds.length > 0) {
    const have = await query<{ id: string }>(`SELECT id FROM membership_plans WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, planIds]);
    if (have.length !== planIds.length) throw new MembershipError("plan_not_found", "One of those plans does not exist", 404);
  }
  if (input.mode === "members_discount" && !(input.discount_percent && input.discount_percent > 0)) throw new MembershipError("invalid", "Enter the percentage members save", 422);
  const discountBp = input.mode === "members_discount" ? clampDiscountBp((input.discount_percent ?? 0) * 100) : 0;
  const plans = input.mode === "open" ? [] : planIds;
  const hit = await query<{ id: string }>(`UPDATE class_access_rules SET mode = $3, plan_ids = $4, discount_bp = $5, updated_by = $6, updated_at = NOW() WHERE user_id = $1 AND booking_type_id = $2 RETURNING id`, [dataId, bookingTypeId, input.mode, JSON.stringify(plans), discountBp, by]);
  if (hit.length === 0) {
    // The unique index (user_id, booking_type_id) decides a race between two first saves.
    await query(
      `INSERT INTO class_access_rules (id, user_id, booking_type_id, mode, plan_ids, discount_bp, updated_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
       ON CONFLICT (user_id, booking_type_id) DO UPDATE SET mode = EXCLUDED.mode, plan_ids = EXCLUDED.plan_ids, discount_bp = EXCLUDED.discount_bp, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [randomUUID(), dataId, bookingTypeId, input.mode, JSON.stringify(plans), discountBp, by]
    );
  }
  return { booking_type_id: bookingTypeId, mode: input.mode, planIds: plans, discountBp };
}

export interface MembershipCover {
  subscriptionId: string;
  planId: string;
}

/**
 * The membership (trialing, active or past due) that counts for a class, held by this contact or, when only an
 * address is known, by a contact with that address. Callers decide whether the address was proven.
 */
export async function findMembership(dataId: string, rule: AccessRule, who: { contactId?: string | null; email?: string | null }): Promise<MembershipCover | null> {
  if (rule.mode === "open") return null;
  const ids = new Set<string>();
  if (who.contactId) ids.add(who.contactId);
  const email = who.email?.trim().toLowerCase();
  if (email) {
    const rows = await query<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND LOWER(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 20`, [dataId, email]);
    for (const r of rows) ids.add(r.id);
  }
  if (ids.size === 0) return null;
  try {
    const subs = await query<{ id: string; plan_id: string }>(
      `SELECT id, plan_id FROM customer_subscriptions WHERE user_id = $1 AND contact_id = ANY($2::text[]) AND status = ANY($3::text[]) ORDER BY created_at ASC LIMIT 50`,
      [dataId, [...ids], [...ACCESS_STATUSES]]
    );
    const hit = subs.find((s) => planCounts(rule, s.plan_id));
    return hit ? { subscriptionId: hit.id, planId: hit.plan_id } : null;
  } catch (err) {
    if (undefinedTable(err)) return null;
    throw err;
  }
}

/** For the public class list: what each class's access means, naming only plans that are public. */
export async function publicAccessFor(dataId: string, typeIds: readonly string[]): Promise<Map<string, PublicAccess>> {
  const out = new Map<string, PublicAccess>();
  const wanted = new Set(typeIds);
  const rules = (await listAccessRules(dataId)).filter((r) => r.mode !== "open" && wanted.has(r.booking_type_id));
  if (rules.length === 0) return out;
  const plans = await query<{ id: string; name: string; visibility: string; active: boolean }>(`SELECT id, name, visibility, active FROM membership_plans WHERE user_id = $1 AND active = TRUE LIMIT 500`, [dataId]).catch(() => []);
  for (const r of rules) {
    const counted = r.planIds.length === 0 ? plans : plans.filter((p) => r.planIds.includes(p.id));
    out.set(r.booking_type_id, {
      mode: r.mode,
      planNames: counted.filter((p) => p.visibility === "public").map((p) => p.name).slice(0, 5),
      anyPlan: r.planIds.length === 0,
      discountPercent: r.mode === "members_discount" ? r.discountBp / 100 : null,
    });
  }
  return out;
}

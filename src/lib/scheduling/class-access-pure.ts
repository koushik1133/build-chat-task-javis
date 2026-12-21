/** What a membership gives at class booking. Pure: safe for client components and unit tests. */

export const ACCESS_MODES = ["open", "members_only", "members_free", "members_discount"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export interface AccessRule {
  mode: AccessMode;
  /** Plans that count. Empty = any plan the business sells. */
  planIds: string[];
  /** members_discount: basis points off, 0 to 10000. */
  discountBp: number;
}

export const OPEN_ACCESS: AccessRule = { mode: "open", planIds: [], discountBp: 0 };

export const isAccessMode = (v: unknown): v is AccessMode => typeof v === "string" && (ACCESS_MODES as readonly string[]).includes(v);

export function parsePlanIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 100).slice(0, 50) : [];
  } catch {
    return [];
  }
}

export function clampDiscountBp(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(10_000, Math.max(0, n)) : 0;
}

/** Does a membership of this plan count for the rule? */
export function planCounts(rule: Pick<AccessRule, "planIds">, planId: string): boolean {
  return rule.planIds.length === 0 || rule.planIds.includes(planId);
}

export interface SeatTerms {
  /** May book at all. */
  allowed: boolean;
  /** The membership pays for the seat: no pack credit and no payment is asked for. */
  included: boolean;
  /** Basis points off the class price for this booking (members_discount only). */
  discountBp: number;
}

/**
 * The order is membership, then pack, then pay: this answers the first step. A booking that is not covered
 * here goes on to the pack credit and then to the class's own payment rule.
 */
export function seatTerms(rule: AccessRule, member: boolean): SeatTerms {
  switch (rule.mode) {
    case "members_only":
      return { allowed: member, included: member, discountBp: 0 };
    case "members_free":
      return { allowed: true, included: member, discountBp: 0 };
    case "members_discount":
      return { allowed: true, included: false, discountBp: member ? rule.discountBp : 0 };
    default:
      return { allowed: true, included: false, discountBp: 0 };
  }
}

/** What a public booking page tells the visitor. Never says anything about the visitor. */
export interface PublicAccess {
  mode: AccessMode;
  /** Names of public plans that count. Empty with `anyPlan` false means private plans only. */
  planNames: string[];
  anyPlan: boolean;
  /** members_discount: whole or fractional percent off. */
  discountPercent: number | null;
}

/** Does a class need the emailed confirmation step? Members are recognised only by an address the visitor proved they own. */
export function needsProvenEmail(mode: AccessMode, requiresPayment: boolean): boolean {
  return requiresPayment || mode === "members_only";
}

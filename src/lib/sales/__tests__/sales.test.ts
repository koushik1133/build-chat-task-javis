import { describe, expect, it } from "vitest";
import { bandFor, closedStats, CommissionPlanSchema, coolBelow, decayed, entryAmounts, forecast, isOpenAt, marginalCommission, missedVerdict, optedOutInThread, parseAmount, scoreLead, StagesSchema, stageProbability, textableNumber, tierPeriodKey, DEFAULT_STAGES, type EntryForCalc, type ScoreRule } from "../types";

const rule = (p: Partial<ScoreRule>): ScoreRule => ({ id: "r", label: "r", kind: "activity", signal: "form_submitted", op: null, value: null, points: 20, half_life_days: 30, max_points: null, active: true, ...p });
const now = new Date("2026-06-01T00:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
const contact = { email: "a@acme.example", phone: "+1", company: "Acme", role: null, lifecycle: "lead", tags: ["VIP"], language: null };

describe("pipeline", () => {
  it("needs one won and one lost stage", () => {
    expect(StagesSchema.safeParse(DEFAULT_STAGES).success).toBe(true);
    expect(StagesSchema.safeParse(DEFAULT_STAGES.filter((s) => s.kind !== "lost")).success).toBe(false);
    expect(StagesSchema.safeParse([...DEFAULT_STAGES, { ...DEFAULT_STAGES[4], id: "won2" }]).success).toBe(false);
  });
  it("weights by stage or override, never for closed stages", () => {
    expect(stageProbability({ kind: "open", probability: 50 })).toBe(50);
    expect(stageProbability({ kind: "open", probability: 50 }, 80)).toBe(80);
    expect(stageProbability({ kind: "lost", probability: 90 }, 80)).toBe(0);
  });
  it("forecasts per month, owner and currency, with overdue and undated kept apart", () => {
    const d = (p: Partial<{ value_minor: number; currency: string; probability: number; expected_close: string | null; owner_user_id: string | null }>) => ({ value_minor: 1001, currency: "USD", probability: 50, expected_close: "2026-07-10", owner_user_id: "a", ...p });
    const cells = forecast([d({}), d({}), d({ currency: "EUR" }), d({ expected_close: null }), d({ expected_close: "2026-01-01" })], "2026-06-15");
    expect(cells.map((c) => [c.month, c.currency, c.deals])).toEqual([["overdue", "USD", 1], ["2026-07", "EUR", 1], ["2026-07", "USD", 2], ["undated", "USD", 1]]);
    expect(cells[2].weighted_minor).toBe(1002);
  });
  it("win rate and cycle time", () => {
    const s = closedStats([
      { status: "won", created_at: daysAgo(20), closed_at: daysAgo(10), owner_user_id: null, value_minor: 100, currency: "USD", lost_reason: null },
      { status: "won", created_at: daysAgo(10), closed_at: daysAgo(5), owner_user_id: null, value_minor: 50, currency: "USD", lost_reason: null },
      { status: "lost", created_at: daysAgo(10), closed_at: daysAgo(5), owner_user_id: null, value_minor: 50, currency: "USD", lost_reason: "price" },
    ]);
    expect(s).toMatchObject({ won: 2, lost: 1, win_rate_pct: 66.7, avg_cycle_days: 7.5, won_value: { USD: 150 }, lost_reasons: { price: 1 } });
    expect(closedStats([]).win_rate_pct).toBeNull();
  });
});

describe("lead score", () => {
  it("decays, caps and explains", () => {
    expect(decayed(20, 30, 30)).toBe(10);
    expect(decayed(20, 900, null)).toBe(20);
    const r = scoreLead([rule({}), rule({ id: "c", points: 15, half_life_days: null, max_points: 20, signal: "email_clicked" }), rule({ id: "f", kind: "fit", signal: "company", op: "set", points: 10 }), rule({ id: "t", kind: "fit", signal: "tag", op: "is", value: "vip, gold", points: 5 })], contact, { form_submitted: [daysAgo(30)], email_clicked: [daysAgo(1), daysAgo(2)] }, now);
    expect(r).toMatchObject({ score: 45, fit: 15, activity: 30 });
    expect(r.parts.find((p) => p.rule_id === "c")).toMatchObject({ points: 20, count: 2, capped: true });
  });
  it("stays between 0 and 100, ignores the future and inactive rules", () => {
    expect(scoreLead([rule({ points: -100, half_life_days: null })], contact, { form_submitted: [daysAgo(1)] }, now).score).toBe(0);
    expect(scoreLead([rule({ points: 100, half_life_days: null })], contact, { form_submitted: [daysAgo(1), daysAgo(2)] }, now).score).toBe(100);
    expect(scoreLead([rule({})], contact, { form_submitted: [daysAgo(-5)] }, now).score).toBe(0);
    expect(scoreLead([rule({ active: false })], contact, { form_submitted: [daysAgo(1)] }, now).parts).toEqual([]);
  });
  it("bands and cooling", () => {
    const s = { warm_at: 25, qualified_at: 60 };
    expect([bandFor(24, s), bandFor(25, s), bandFor(60, s)]).toEqual(["cold", "warm", "qualified"]);
    expect(coolBelow(60)).toBe(48);
  });
});

describe("commission", () => {
  const tiers = [{ from_minor: 0, rate_bp: 300 }, { from_minor: 100_000, rate_bp: 500 }];
  const e = (p: Partial<EntryForCalc> & { id: string }): EntryForCalc => ({ kind: "earn", ref_entry_id: null, plan_id: "p", base_minor: 100_000, period_key: "2026-05", earned_at: `2026-05-0${p.id.slice(-1)}T00:00:00Z`, amount_minor: null, ...p });
  it("pays each slice at its own tier", () => {
    expect(marginalCommission(tiers, 0, 50_000)).toBe(1500);
    expect(marginalCommission(tiers, 50_000, 100_000)).toBe(1500 + 2500);
    expect(marginalCommission(tiers, 200_000, 100_000)).toBe(5000);
  });
  it("accumulates per period in the order earned, whatever the order read", () => {
    const plans = new Map([["p", { kind: "tiered" as const, rate_bp: 0, tiers, tier_period: "month" as const }]]);
    const a = entryAmounts([e({ id: "e2" }), e({ id: "e1" }), e({ id: "e3", period_key: "2026-06", earned_at: "2026-06-01T00:00:00Z" })], plans);
    expect([a.get("e1"), a.get("e2"), a.get("e3")]).toEqual([3000, 5000, 3000]);
    expect(tierPeriodKey("2026-05", "quarter")).toBe("2026-Q2");
  });
  it("takes back the refunded share and never more than was paid", () => {
    const plans = new Map([["p", { kind: "percent" as const, rate_bp: 1000, tiers: [], tier_period: "month" as const }]]);
    const c = (id: string, base: number) => e({ id, kind: "clawback", ref_entry_id: "e1", base_minor: base });
    const a = entryAmounts([e({ id: "e1", amount_minor: 10_001 }), c("c2", -33_333), c("c3", -33_333), c("c4", -33_334)], plans);
    expect((a.get("c2") ?? 0) + (a.get("c3") ?? 0) + (a.get("c4") ?? 0)).toBe(-10_001);
    expect(entryAmounts([e({ id: "e1" }), c("c2", -500_000)], plans).get("c2")).toBe(-10_000);
  });
  it("validates plans", () => {
    expect(CommissionPlanSchema.safeParse({ name: "x", kind: "tiered", tiers }).success).toBe(false);
    expect(CommissionPlanSchema.safeParse({ name: "x", kind: "tiered", tiers, currency: "usd" }).success).toBe(true);
    expect(CommissionPlanSchema.safeParse({ name: "x", kind: "percent" }).success).toBe(false);
  });
  it("reads amounts in the currency's own decimals", () => {
    expect(parseAmount("1,250.5", "USD")).toBe(125_050);
    expect(parseAmount("1250", "JPY")).toBe(1250);
    expect(parseAmount("-1", "USD")).toBeNull();
  });
});

describe("missed calls", () => {
  it("knows who can be texted", () => {
    expect(textableNumber("+1 (415) 555-0100")).toBe("+14155550100");
    for (const n of ["anonymous", "+266696687", "5550100", "", "+1234"]) expect(textableNumber(n), n).toBeNull();
  });
  it("decides from the final status", () => {
    expect(missedVerdict("completed", true)).toBe("helped");
    expect(missedVerdict("completed", false)).toBe("missed");
    expect(missedVerdict("no-answer", false)).toBe("missed");
    expect(missedVerdict("in-progress", false)).toBe("waiting");
  });
  it("respects hours and the latest keyword", () => {
    expect(isOpenAt([{ weekday: 1, start_minute: 540, end_minute: 1020 }], 1, 540)).toBe(true);
    expect(isOpenAt([{ weekday: 1, start_minute: 540, end_minute: 1020 }], 1, 1020)).toBe(false);
    expect(optedOutInThread([{ role: "user", content: "STOP" }, { role: "assistant", content: "ok" }])).toBe(true);
    expect(optedOutInThread([{ role: "user", content: "stop" }, { role: "user", content: "START" }])).toBe(false);
    expect(optedOutInThread([{ role: "user", content: "please stop by tomorrow" }])).toBe(false);
  });
});

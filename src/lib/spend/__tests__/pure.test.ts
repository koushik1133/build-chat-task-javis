import { describe, expect, it } from "vitest";
import { fxFactor } from "@/lib/money/fx";
import {
  approvalChain,
  cardDedupeKey,
  claimTotals,
  convertAmount,
  dupKey,
  evaluateClaim,
  extractReceiptFields,
  groupPayouts,
  hasBlocking,
  isRealYmd,
  mapCardRows,
  mayDecide,
  merchantSimilarity,
  mileageAmount,
  nextStep,
  parseAmountToMinor,
  parseLooseDate,
  parseReceiptJson,
  perDiemAmount,
  perDiemRate,
  pickMatches,
  scoreCardMatch,
  timeoutFallback,
  type EngineItem,
} from "../pure";
import { DEFAULT_POLICY, PolicyConfigSchema, type PolicyConfig } from "../types";

const policy = (over: Partial<PolicyConfig> = {}): PolicyConfig => PolicyConfigSchema.parse({ ...DEFAULT_POLICY, ...over });

const item = (over: Partial<EngineItem>): EngineItem => ({
  id: over.id ?? "i1",
  kind: "expense",
  category: "meals",
  spent_on: "2026-03-04", // Wednesday
  amount_minor: 1000,
  receipt_attachment_id: "r1",
  dup_key: null,
  status: "pending",
  ...over,
});

describe("policy engine", () => {
  it("passes a clean item", () => {
    const v = evaluateClaim(policy(), [item({})]);
    expect(v.get("i1")).toEqual([]);
  });

  it("flags disallowed categories as blocking", () => {
    const v = evaluateClaim(policy(), [item({ category: "casino" })]);
    expect(v.get("i1")?.map((x) => x.code)).toEqual(["disallowed_category"]);
    expect(hasBlocking(v.values())).toBe(true);
  });

  it("flags per-claim, per-day and per-month limits (history counts towards day/month)", () => {
    const p = policy({ categories: [{ key: "meals", label: "Meals", per_claim_limit_minor: 3000, per_day_limit_minor: 2500, per_month_limit_minor: 5000 }] });
    const items = [item({ id: "a", amount_minor: 2000 }), item({ id: "b", amount_minor: 1500, spent_on: "2026-03-05" })];
    const v = evaluateClaim(p, items, { otherItems: [{ category: "meals", spent_on: "2026-03-05", amount_minor: 2000 }], duplicateKeys: new Set() });
    expect(v.get("a")?.map((x) => x.code)).toEqual(["over_limit_claim", "over_limit_month"]);
    expect(v.get("b")?.map((x) => x.code)).toEqual(["over_limit_claim", "over_limit_day", "over_limit_month"]);
    expect(hasBlocking(v.values())).toBe(false);
  });

  it("requires a receipt above the threshold (category override wins)", () => {
    const p = policy({ receipt_required_above_minor: 2500, categories: [{ key: "meals", label: "Meals" }, { key: "fuel", label: "Fuel", receipt_required_above_minor: 0 }] });
    const v = evaluateClaim(p, [
      item({ id: "small", amount_minor: 2500, receipt_attachment_id: null }),
      item({ id: "big", amount_minor: 2501, receipt_attachment_id: null }),
      item({ id: "fuel", category: "fuel", amount_minor: 1, receipt_attachment_id: null }),
    ]);
    expect(v.get("small")).toEqual([]);
    expect(v.get("big")?.[0].code).toBe("missing_receipt");
    expect(v.get("fuel")?.[0].code).toBe("missing_receipt");
  });

  it("flags weekends (not for mileage / per diem) and can be switched off", () => {
    const sat = "2026-03-07";
    expect(evaluateClaim(policy(), [item({ spent_on: sat })]).get("i1")?.map((x) => x.code)).toEqual(["weekend"]);
    expect(evaluateClaim(policy(), [item({ spent_on: sat, kind: "mileage", category: "mileage" })]).get("i1")).toEqual([]);
    expect(evaluateClaim(policy({ flag_weekend: false }), [item({ spent_on: sat })]).get("i1")).toEqual([]);
  });

  it("ignores rejected items for limits and flags", () => {
    const p = policy({ categories: [{ key: "meals", label: "Meals", per_claim_limit_minor: 1500 }] });
    const v = evaluateClaim(p, [item({ id: "a" }), item({ id: "b", status: "rejected" })]);
    expect(v.get("a")).toEqual([]);
    expect(v.get("b")).toEqual([]);
  });
});

describe("duplicate detection", () => {
  it("normalises merchant and keys on amount + currency + date", () => {
    expect(dupKey("expense", "Joe's Café #12", 1250, "usd", "2026-03-04")).toBe("joescafe12|1250|USD|2026-03-04");
    expect(dupKey("expense", "JOES CAFE 12", 1250, "USD", "2026-03-04")).toBe(dupKey("expense", "Joe's Café #12", 1250, "USD", "2026-03-04"));
    expect(dupKey("mileage", "x", 1, "USD", "2026-03-04")).toBeNull();
    expect(dupKey("expense", "  ", 1, "USD", "2026-03-04")).toBeNull();
  });

  it("flags duplicates within a claim and across the org", () => {
    const k = "acme|100|USD|2026-03-04";
    const within = evaluateClaim(policy(), [item({ id: "a", dup_key: k }), item({ id: "b", dup_key: k })]);
    expect(within.get("a")?.map((x) => x.code)).toContain("duplicate");
    expect(within.get("b")?.map((x) => x.code)).toContain("duplicate");
    const across = evaluateClaim(policy(), [item({ id: "a", dup_key: k })], { otherItems: [], duplicateKeys: new Set([k]) });
    expect(across.get("a")?.map((x) => x.code)).toEqual(["duplicate"]);
  });
});

describe("mileage and per diem math", () => {
  it("mileage = distance × rate, decimals allowed, round trip doubles", () => {
    expect(mileageAmount(42, 30)).toBe(1260);
    expect(mileageAmount(10.5, 58.5)).toBe(614); // 614.25 → 614
    expect(mileageAmount(1, 0.5)).toBe(1); // 0.5 rounds half up
    expect(mileageAmount(12.345, 100)).toBe(1235); // distance kept to 2 dp
    expect(mileageAmount(20, 30, true)).toBe(1200);
    expect(mileageAmount(0, 30)).toBe(0);
  });

  it("per diem pays full days, travel days at the percentage, and fractions pro rata", () => {
    expect(perDiemAmount(5000, 3)).toBe(15000);
    expect(perDiemAmount(5000, 3, true, 75)).toBe(12500); // 1×50 + 2×37.5
    expect(perDiemAmount(5000, 1, true, 75)).toBe(5000); // a one-day trip has no travel days
    expect(perDiemAmount(3333, 0.5)).toBe(1667);
    expect(perDiemAmount(0, 3)).toBe(0);
  });

  it("per diem rate by destination, prefix, then default", () => {
    const p = policy({ per_diem: { rates: [{ destination: "London", daily_minor: 9000 }, { destination: "Paris", daily_minor: 8000 }], default_daily_minor: 5000, travel_day_pct: 75 } });
    expect(perDiemRate(p, "london")).toBe(9000);
    expect(perDiemRate(p, "Paris, FR")).toBe(8000);
    expect(perDiemRate(p, "Leeds")).toBe(5000);
  });
});

describe("fx conversion", () => {
  const rates = [
    { base: "EUR", quote: "USD", rate: "1.1", as_of: "2026-01-01T00:00:00Z" },
    { base: "EUR", quote: "USD", rate: "1.2", as_of: "2026-02-01T00:00:00Z" },
    { base: "GBP", quote: "EUR", rate: "1.25", as_of: "2026-02-01T00:00:00Z" },
  ];
  it("uses the newest org rate, its inverse, or a pivot", () => {
    expect(convertAmount(1000, "EUR", "USD", fxFactor("EUR", "USD", rates))).toEqual({ amount_minor: 1200, fx_rate: "1.2" });
    expect(convertAmount(1200, "USD", "EUR", fxFactor("USD", "EUR", rates))?.amount_minor).toBe(1000);
    expect(convertAmount(1000, "GBP", "USD", fxFactor("GBP", "USD", rates))?.amount_minor).toBe(1500);
  });
  it("same currency is identity; no rate → null; manual rate wins", () => {
    expect(convertAmount(999, "usd", "USD", null)).toEqual({ amount_minor: 999, fx_rate: null });
    expect(convertAmount(1000, "JPY", "USD", fxFactor("JPY", "USD", rates))).toBeNull();
    expect(convertAmount(1000, "JPY", "USD", null, "0.0067")).toEqual({ amount_minor: 670, fx_rate: "0.0067" });
    expect(convertAmount(1000, "EUR", "USD", 1.2, "1.05")?.amount_minor).toBe(1050);
  });
});

describe("approval routing + escalation", () => {
  const p = policy({
    approval: {
      approver_user_ids: ["boss"],
      escalations: [
        { above_minor: 100000, approver_user_ids: ["director"] },
        { above_minor: 50000, approver_user_ids: ["head"] },
      ],
      finance_approval: true,
      finance_user_ids: ["cfo"],
      escalate_after_days: 3,
    },
  });

  it("manager first (falls back to configured approvers), escalations ascending, finance last", () => {
    expect(approvalChain(p, { amount_minor: 10000, managerUserIds: ["mgr"], claimantUserId: "me" }).map((s) => [s.stage, s.level, s.approvers])).toEqual([
      ["manager", 0, ["mgr"]],
      ["finance", 0, ["cfo"]],
    ]);
    expect(approvalChain(p, { amount_minor: 150000, managerUserIds: [], claimantUserId: "me" }).map((s) => [s.stage, s.level, s.approvers])).toEqual([
      ["manager", 0, ["boss"]],
      ["escalation", 1, ["head"]],
      ["escalation", 2, ["director"]],
      ["finance", 0, ["cfo"]],
    ]);
  });

  it("never routes a claim to its own claimant", () => {
    const chain = approvalChain(p, { amount_minor: 10, managerUserIds: ["me"], claimantUserId: "me" });
    expect(chain[0].approvers).toEqual(["boss"]);
    const noOne = approvalChain(policy(), { amount_minor: 10, managerUserIds: [], claimantUserId: "me" });
    expect(noOne[0].approvers).toEqual([]);
  });

  it("nextStep walks the chain and re-evaluates after a partial rejection", () => {
    const big = approvalChain(p, { amount_minor: 60000, managerUserIds: ["mgr"], claimantUserId: null });
    expect(nextStep(big, null)?.stage).toBe("manager");
    expect(nextStep(big, { stage: "manager", level: 0 })).toMatchObject({ stage: "escalation", level: 1 });
    // After rejecting lines the approved amount drops below the threshold: escalation is skipped.
    const small = approvalChain(p, { amount_minor: 40000, managerUserIds: ["mgr"], claimantUserId: null });
    expect(nextStep(small, { stage: "manager", level: 0 })?.stage).toBe("finance");
    expect(nextStep(small, { stage: "finance", level: 0 })).toBeNull();
    expect(nextStep(approvalChain(policy(), { amount_minor: 1, managerUserIds: [], claimantUserId: null }), { stage: "manager", level: 0 })).toBeNull();
  });

  it("time-out fallback: manager → configured approvers → first escalation group → billing editors", () => {
    expect(timeoutFallback(p, { stage: "manager", level: 0, approvers: ["mgr"] }, null)).toEqual(["boss"]);
    expect(timeoutFallback(p, { stage: "manager", level: 0, approvers: ["boss"] }, null)).toEqual(["head"]);
    expect(timeoutFallback(p, { stage: "finance", level: 0, approvers: ["cfo"] }, null)).toEqual([]);
    expect(timeoutFallback(p, { stage: "finance", level: 0, approvers: [] }, null)).toBeNull();
  });

  it("mayDecide: named approvers, owner/admin override, open steps for billing editors, never self", () => {
    const actor = (userId: string, role = "member", canEditBilling = false) => ({ userId, role, canEditBilling });
    expect(mayDecide(["mgr"], actor("mgr"), "me")).toBe(true);
    expect(mayDecide(["mgr"], actor("other"), "me")).toBe(false);
    expect(mayDecide(["mgr"], actor("own", "owner"), "me")).toBe(true);
    expect(mayDecide([], actor("m", "manager", true), "me")).toBe(true);
    expect(mayDecide([], actor("m", "member", false), "me")).toBe(false);
    expect(mayDecide(["me"], actor("me", "owner", true), "me")).toBe(false);
  });
});

describe("claim totals + partial rejection", () => {
  it("rejected lines drop out; company-card lines are not reimbursable", () => {
    const t = claimTotals([
      { amount_minor: 1000, tax_minor: 100, status: "approved", paid_by: "personal", violations: [] },
      { amount_minor: 2500, tax_minor: 0, status: "rejected", paid_by: "personal", violations: [{ code: "missing_receipt", severity: "warn", message: "" }] },
      { amount_minor: 4000, tax_minor: 400, status: "pending", paid_by: "company_card", violations: [{ code: "weekend", severity: "warn", message: "" }] },
    ]);
    expect(t).toEqual({ total_minor: 5000, approved_minor: 5000, rejected_minor: 2500, reimbursable_minor: 1000, tax_minor: 500, item_count: 3, flag_count: 1 });
  });
});

describe("card statements", () => {
  it("parses loose dates and amounts", () => {
    expect(parseLooseDate("2026-03-04")).toBe("2026-03-04");
    expect(parseLooseDate("03/04/2026")).toBe("2026-03-04");
    expect(parseLooseDate("03/04/2026", true)).toBe("2026-04-03");
    expect(parseLooseDate("25/12/2026")).toBe("2026-12-25");
    expect(parseLooseDate("4 Mar 2026")).toBe("2026-03-04");
    expect(parseLooseDate("Mar 4, 2026")).toBe("2026-03-04");
    expect(parseLooseDate("2026-02-30")).toBeNull();
    expect(parseAmountToMinor("$1,234.56")).toBe(123456);
    expect(parseAmountToMinor("1.234,56")).toBe(123456);
    expect(parseAmountToMinor("12,5")).toBe(1250);
    expect(parseAmountToMinor("(12.00)")).toBe(1200);
    expect(parseAmountToMinor("abc")).toBeNull();
    expect(isRealYmd("2026-02-29")).toBe(false);
    expect(isRealYmd("2028-02-29")).toBe(true);
  });

  it("maps CSV columns, skips credits, reports bad rows", () => {
    const headers = ["Transaction Date", "Description", "Amount", "Card"];
    const out = mapCardRows(
      [
        { "Transaction Date": "2026-03-04", Description: "UBER *TRIP", Amount: "23.10", Card: "**** 4242" },
        { "Transaction Date": "2026-03-05", Description: "REFUND", Amount: "-5.00", Card: "4242" },
        { "Transaction Date": "nope", Description: "X", Amount: "1", Card: "" },
      ],
      headers,
      { currency: "usd" }
    );
    expect(out.rows).toEqual([{ posted_on: "2026-03-04", merchant: "UBER *TRIP", amount_minor: 2310, currency: "USD", card_last4: "4242", description: null }]);
    expect(out.skipped).toBe(1);
    expect(out.errors).toEqual([{ row: 3, error: "unreadable date" }]);
    expect(mapCardRows([], ["foo"], { currency: "USD" }).errors[0].row).toBe(0);
    expect(cardDedupeKey(out.rows[0])).toBe("2026-03-04|ubertrip|2310|USD|4242");
  });

  it("scores and picks one-to-one matches", () => {
    expect(merchantSimilarity("UBER *TRIP HELP.UBER.COM", "Uber")).toBeGreaterThanOrEqual(0.9);
    expect(merchantSimilarity("Starbucks", "Shell")).toBe(0);
    const txn = { id: "t1", posted_on: "2026-03-05", merchant: "UBER *TRIP", amount_minor: 2310, currency: "USD" };
    const exact = { id: "a", spent_on: "2026-03-04", merchant: "Uber", original_amount_minor: 2310, original_currency: "USD" };
    expect(scoreCardMatch(txn, exact)).toBe(90);
    expect(scoreCardMatch(txn, { ...exact, original_amount_minor: 2311 })).toBe(0);
    expect(scoreCardMatch(txn, { ...exact, original_currency: "EUR" })).toBe(0);
    expect(scoreCardMatch(txn, { ...exact, spent_on: "2026-02-20" })).toBe(0);
    const picks = pickMatches([txn, { ...txn, id: "t2" }], [exact, { ...exact, id: "b", merchant: "Other" }]);
    // "b" scores 72 (amount + date, no merchant overlap): below the auto-match bar, left for manual review.
    expect(picks).toEqual([{ txn_id: "t1", item_id: "a", score: 90 }]);
    expect(pickMatches([txn], [exact, { ...exact, id: "b", merchant: "Other" }], 1)).toEqual([{ txn_id: "t1", item_id: "a", score: 90 }]);
  });
});

describe("receipt OCR-lite", () => {
  it("extracts merchant, date, total, tax and currency from receipt text", () => {
    const text = ["CORNER BISTRO", "12 High Street", "Date: 2026-03-04 12:31", "Burger        14.50", "Soda           3.00", "Subtotal      17.50", "VAT 20%        3.50", "TOTAL £21.00", "Thank you!"].join("\n");
    expect(extractReceiptFields(text)).toEqual({ source: "pdf_text", merchant: "CORNER BISTRO", date: "2026-03-04", total_minor: 2100, tax_minor: 350, currency: "GBP", needs_confirmation: true });
  });
  it("returns nulls when nothing is readable", () => {
    expect(extractReceiptFields("")).toMatchObject({ merchant: null, date: null, total_minor: null, tax_minor: null, currency: null });
  });
  it("parses model JSON defensively", () => {
    expect(parseReceiptJson('Sure: {"merchant":"Acme","date":"Mar 4, 2026","total":12.5,"tax":"1.25","currency":"usd"}', "pdf_llm")).toEqual({ source: "pdf_llm", merchant: "Acme", date: "2026-03-04", total_minor: 1250, tax_minor: 125, currency: "USD", needs_confirmation: true });
    expect(parseReceiptJson("no json here", "pdf_llm")).toBeNull();
    expect(parseReceiptJson('{"total": -4, "currency": "dollars"}', "pdf_llm")).toMatchObject({ total_minor: null, currency: null });
  });
});

describe("payout grouping", () => {
  it("one line per payee and currency; zero lines dropped", () => {
    const lines = groupPayouts([
      { id: "c1", staff_id: "s1", claimant_user_id: null, payee: "Ben", email: "b@x.test", reimbursable_minor: 1000, currency: "USD" },
      { id: "c2", staff_id: "s1", claimant_user_id: null, payee: "Ben", email: "b@x.test", reimbursable_minor: 500, currency: "USD" },
      { id: "c3", staff_id: null, claimant_user_id: "u1", payee: "Ann", email: null, reimbursable_minor: 200, currency: "USD" },
      { id: "c4", staff_id: "s2", claimant_user_id: null, payee: "Cy", email: null, reimbursable_minor: 0, currency: "USD" },
    ]);
    expect(lines).toEqual([
      { staff_id: null, payee: "Ann", email: null, claim_ids: ["c3"], amount_minor: 200, currency: "USD" },
      { staff_id: "s1", payee: "Ben", email: "b@x.test", claim_ids: ["c1", "c2"], amount_minor: 1500, currency: "USD" },
    ]);
  });
});

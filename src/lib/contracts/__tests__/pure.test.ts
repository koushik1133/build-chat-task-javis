import { describe, expect, it } from "vitest";
import {
  addMonths,
  addMonthsEom,
  assembleContractBody,
  assertTransition,
  canTransition,
  inForceStatus,
  isIsoDate,
  missingLibraryClauses,
  noticeDeadline,
  redlineSummary,
  reminderWindowOpen,
  renewalTerm,
  selectApprovalRule,
  termEndDate,
  TRANSITIONS,
  validateRiskFlags,
} from "../pure";
import { CONTRACT_STATUSES, type ApprovalRuleDTO } from "../types";

function rule(p: Partial<ApprovalRuleDTO> & { id: string }): ApprovalRuleDTO {
  return { name: p.id, priority: 100, contract_types: [], min_value_minor: null, max_value_minor: null, currency: null, approver_user_ids: ["u1"], active: true, created_at: "2026-01-01T00:00:00.000Z", ...p };
}

describe("approval rule selection", () => {
  const rules = [
    rule({ id: "big", min_value_minor: 1_000_000 }),
    rule({ id: "nda", contract_types: ["nda"] }),
    rule({ id: "eur", currency: "EUR", priority: 50 }),
    rule({ id: "off", active: false, priority: 1 }),
    rule({ id: "mid", min_value_minor: 100_000, max_value_minor: 999_999 }),
  ];

  it("returns null when nothing matches", () => {
    expect(selectApprovalRule([rule({ id: "x", min_value_minor: 10 })], { contract_type: "msa", value_minor: 5, currency: "USD" })).toBeNull();
  });
  it("matches by value band, inclusive at both ends", () => {
    expect(selectApprovalRule(rules, { contract_type: "msa", value_minor: 100_000, currency: "USD" })?.id).toBe("mid");
    expect(selectApprovalRule(rules, { contract_type: "msa", value_minor: 999_999, currency: "USD" })?.id).toBe("mid");
    expect(selectApprovalRule(rules, { contract_type: "msa", value_minor: 1_000_000, currency: "USD" })?.id).toBe("big");
  });
  it("lower priority number wins over specificity; inactive rules are ignored", () => {
    expect(selectApprovalRule(rules, { contract_type: "nda", value_minor: 2_000_000, currency: "EUR" })?.id).toBe("eur");
  });
  it("on equal priority prefers type-restricted rules, then the higher minimum", () => {
    expect(selectApprovalRule(rules, { contract_type: "nda", value_minor: 2_000_000, currency: "USD" })?.id).toBe("nda");
    expect(selectApprovalRule(rules, { contract_type: "msa", value_minor: 2_000_000, currency: "USD" })?.id).toBe("big");
  });
  it("currency comparison is case-insensitive and type lists are exclusive", () => {
    expect(selectApprovalRule([rule({ id: "c", currency: "eur" })], { contract_type: "msa", value_minor: 1, currency: "EUR" })?.id).toBe("c");
    expect(selectApprovalRule([rule({ id: "t", contract_types: ["lease"] })], { contract_type: "msa", value_minor: 1, currency: "USD" })).toBeNull();
  });
});

describe("term, renewal and notice date math", () => {
  it("validates calendar dates", () => {
    expect(isIsoDate("2028-02-29")).toBe(true);
    expect(isIsoDate("2027-02-29")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("2026-1-01")).toBe(false);
  });
  it("adds months with clamping at month ends", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2026-11-15", 3)).toBe("2027-02-15");
  });
  it("end-of-month dates stay at month end", () => {
    expect(addMonthsEom("2026-02-28", 1)).toBe("2026-03-31");
    expect(addMonthsEom("2027-02-28", 12)).toBe("2028-02-29");
    expect(addMonthsEom("2028-02-29", 12)).toBe("2029-02-28");
    expect(addMonthsEom("2026-04-30", 1)).toBe("2026-05-31");
    expect(addMonthsEom("2026-01-30", 1)).toBe("2026-02-28");
  });
  it("computes inclusive term ends", () => {
    expect(termEndDate("2026-01-01", 12)).toBe("2026-12-31");
    expect(termEndDate("2026-03-15", 1)).toBe("2026-04-14");
    expect(termEndDate("2026-01-31", 1)).toBe("2026-02-27");
    expect(() => termEndDate("2026-01-01", 0)).toThrow();
  });
  it("renews into the next term (end-of-month sticky)", () => {
    expect(renewalTerm("2026-12-31", 12)).toEqual({ start_date: "2027-01-01", end_date: "2027-12-31" });
    expect(renewalTerm("2027-02-28", 12)).toEqual({ start_date: "2027-03-01", end_date: "2028-02-29" });
    expect(renewalTerm("2026-06-30", 6)).toEqual({ start_date: "2026-07-01", end_date: "2026-12-31" });
    expect(renewalTerm("2026-06-15", 1)).toEqual({ start_date: "2026-06-16", end_date: "2026-07-15" });
  });
  it("derives notice deadlines across month and year boundaries", () => {
    expect(noticeDeadline("2026-12-31", 30)).toBe("2026-12-01");
    expect(noticeDeadline("2027-03-01", 1)).toBe("2027-02-28");
    expect(noticeDeadline("2028-03-01", 1)).toBe("2028-02-29");
    expect(noticeDeadline("2027-01-15", 60)).toBe("2026-11-16");
    expect(noticeDeadline("2026-12-31", 0)).toBe("2026-12-31");
    expect(noticeDeadline(null, 30)).toBeNull();
    expect(noticeDeadline("2026-12-31", null)).toBeNull();
  });
  it("opens the reminder window at due − lead and keeps it open after the date", () => {
    expect(reminderWindowOpen("2026-12-01", "2026-11-16", 14)).toBe(false);
    expect(reminderWindowOpen("2026-12-01", "2026-11-17", 14)).toBe(true);
    expect(reminderWindowOpen("2026-12-01", "2026-12-05", 14)).toBe(true);
    expect(reminderWindowOpen("2026-03-01", "2026-02-27", 2)).toBe(true);
  });
});

describe("status machine", () => {
  it("covers every status", () => {
    for (const s of CONTRACT_STATUSES) expect(TRANSITIONS[s]).toBeDefined();
  });
  it("allows the happy path", () => {
    const path = ["draft", "in_review", "approved", "sent", "signed", "active", "renewed", "active", "expired"] as const;
    for (let i = 1; i < path.length; i++) expect(canTransition(path[i - 1], path[i]), `${path[i - 1]}→${path[i]}`).toBe(true);
  });
  it("blocks sending before approval and anything after termination", () => {
    expect(canTransition("draft", "sent")).toBe(false);
    expect(canTransition("in_review", "sent")).toBe(false);
    expect(canTransition("terminated", "active")).toBe(false);
    expect(TRANSITIONS.terminated).toEqual([]);
    expect(() => assertTransition("draft", "signed")).toThrow(/cannot become signed/);
  });
  it("terminates only contracts in force", () => {
    expect(canTransition("active", "terminated")).toBe(true);
    expect(canTransition("signed", "terminated")).toBe(true);
    expect(canTransition("draft", "terminated")).toBe(false);
  });
  it("waits for the start date before becoming active", () => {
    expect(inForceStatus("2026-12-01", "2026-11-11", "signed")).toBe("signed");
    expect(inForceStatus("2026-11-11", "2026-11-11", "signed")).toBe("active");
    expect(inForceStatus(null, "2026-11-11", "renewed")).toBe("active");
  });
});

describe("assembly, redlines and library checks", () => {
  it("numbers clauses under the title and intro", () => {
    const body = assembleContractBody("MSA", "Between {{org.name}} and {{counterparty.name}}.", [{ title: "Payment", body_md: "Net 30." }, { title: "Liability", body_md: "Capped." }]);
    expect(body).toBe("# MSA\n\nBetween {{org.name}} and {{counterparty.name}}.\n\n## 1. Payment\n\nNet 30.\n\n## 2. Liability\n\nCapped.\n");
  });
  it("summarises paragraph and term changes", () => {
    expect(redlineSummary(null, "a")).toBe("Initial version");
    expect(redlineSummary("a\n\nb", "a\n\nb")).toBe("Text unchanged");
    const s = redlineSummary("a\n\nb\n\nc", "a\n\nB\n\nc\n\nd", { start_date: "2026-01-01", end_date: "2026-12-31", value_minor: 100 }, { start_date: "2027-01-01", end_date: "2027-12-31", value_minor: 200 });
    expect(s).toContain("2 paragraphs added or changed");
    expect(s).toContain("1 paragraph removed or replaced");
    expect(s).toContain("term 2026-01-01 – 2026-12-31 → 2027-01-01 – 2027-12-31");
    expect(s).toContain("value 100 → 200");
  });
  it("flags approved library clauses missing from a body", () => {
    const flags = missingLibraryClauses("## 1. Payment\nNet 30", [
      { title: "Payment", approved: true, category: "commercial" },
      { title: "Limitation of liability", approved: true, category: "risk" },
      { title: "Draft clause", approved: false, category: "misc" },
    ]);
    expect(flags.map((f) => f.clause)).toEqual(["Limitation of liability"]);
    expect(flags[0].source).toBe("library");
  });
  it("validates model risk flags and drops malformed ones", () => {
    const flags = validateRiskFlags({ flags: [{ clause: "Liability", severity: "high", issue: "Uncapped" }, { clause: "", severity: "high", issue: "x" }, { clause: "IP", severity: "critical", issue: "y" }] });
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ clause: "Liability", severity: "high", source: "ai" });
  });
});

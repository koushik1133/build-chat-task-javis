import { describe, expect, it } from "vitest";
import { addDaysYmd, buildOrgTree, canViewOneOnOne, checklistProgress, goalProgress, reviewAccess, rollupProgress, wouldCreateCycle, type ReviewAccessContext } from "../types";

const review = (over: Partial<Parameters<typeof reviewAccess>[0]> = {}) => ({
  kind: "manager" as const,
  status: "submitted" as const,
  subject_staff_id: "s-sam",
  subject_user_id: "u-sam",
  reviewer_user_id: "u-mia",
  ...over,
});
const ctx = (over: Partial<ReviewAccessContext> = {}): ReviewAccessContext => ({ viewerUserId: "u-x", viewerIsAdmin: false, cycleStatus: "active", managesSubjects: new Set(), ...over });

describe("review visibility (participants + admins only)", () => {
  it("owners/admins see every review, any status", () => {
    expect(reviewAccess(review({ status: "pending" }), ctx({ viewerIsAdmin: true }))).toBe("full");
  });
  it("the reviewer sees their own review, drafts included", () => {
    expect(reviewAccess(review({ status: "pending" }), ctx({ viewerUserId: "u-mia" }))).toBe("full");
  });
  it("an unrelated member — even a manager by role — sees nothing", () => {
    expect(reviewAccess(review(), ctx({ viewerUserId: "u-other" }))).toBe("none");
    expect(reviewAccess(review({ kind: "self", reviewer_user_id: "u-sam" }), ctx({ viewerUserId: "u-other", cycleStatus: "closed" }))).toBe("none");
  });
  it("the subject waits for the cycle to close and sees peers anonymously", () => {
    expect(reviewAccess(review(), ctx({ viewerUserId: "u-sam", cycleStatus: "active" }))).toBe("none");
    expect(reviewAccess(review(), ctx({ viewerUserId: "u-sam", cycleStatus: "closed" }))).toBe("full");
    expect(reviewAccess(review({ kind: "peer", reviewer_user_id: "u-pat" }), ctx({ viewerUserId: "u-sam", cycleStatus: "closed" }))).toBe("anonymous");
    expect(reviewAccess(review({ status: "pending" }), ctx({ viewerUserId: "u-sam", cycleStatus: "closed" }))).toBe("none");
  });
  it("the subject's manager-reviewer reads the submitted self review (not peers)", () => {
    const managing = ctx({ viewerUserId: "u-mia", managesSubjects: new Set(["s-sam"]) });
    expect(reviewAccess(review({ kind: "self", reviewer_user_id: "u-sam" }), managing)).toBe("full");
    expect(reviewAccess(review({ kind: "self", reviewer_user_id: "u-sam", status: "pending" }), managing)).toBe("none");
    expect(reviewAccess(review({ kind: "peer", reviewer_user_id: "u-pat" }), managing)).toBe("none");
  });
});

describe("1:1 note privacy", () => {
  const note = { manager_user_id: "u-mia", report_user_id: "u-sam" };
  it("only the two participants and admins", () => {
    expect(canViewOneOnOne(note, { userId: "u-mia", isAdmin: false })).toBe(true);
    expect(canViewOneOnOne(note, { userId: "u-sam", isAdmin: false })).toBe(true);
    expect(canViewOneOnOne(note, { userId: "u-other", isAdmin: false })).toBe(false);
    expect(canViewOneOnOne(note, { userId: "u-owner", isAdmin: true })).toBe(true);
  });
});

describe("org chart", () => {
  const p = (id: string, manager_id: string | null) => ({ id, display_name: id.toUpperCase(), role_title: null, department: null, manager_id });
  it("nests reports under managers, sorted by name", () => {
    const roots = buildOrgTree([p("ceo", null), p("cto", "ceo"), p("dev2", "cto"), p("dev1", "cto"), p("cfo", "ceo")]);
    expect(roots.map((r) => r.id)).toEqual(["ceo"]);
    expect(roots[0].children.map((c) => c.id)).toEqual(["cfo", "cto"]);
    expect(roots[0].children[1].children.map((c) => c.id)).toEqual(["dev1", "dev2"]);
  });
  it("puts people with missing managers or on a loop at the root so nobody disappears", () => {
    const roots = buildOrgTree([p("a", "b"), p("b", "a"), p("c", "ghost"), p("d", "d")]);
    expect(roots.map((r) => r.id).sort()).toEqual(["a", "b", "c", "d"]);
  });
  it("detects reporting loops before they are saved", () => {
    const managerOf = new Map<string, string | null>([["ceo", null], ["cto", "ceo"], ["dev", "cto"]]);
    expect(wouldCreateCycle(managerOf, "ceo", "dev")).toBe(true);
    expect(wouldCreateCycle(managerOf, "dev", "dev")).toBe(true);
    expect(wouldCreateCycle(managerOf, "dev", "ceo")).toBe(false);
    expect(wouldCreateCycle(managerOf, "dev", null)).toBe(false);
  });
});

describe("checklists + goals", () => {
  it("due dates are relative to the anchor date", () => {
    expect(addDaysYmd("2026-12-01", -5)).toBe("2026-11-26");
    expect(addDaysYmd("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("progress counts done and overdue tasks", () => {
    expect(checklistProgress([{ done_at: "x", due_on: "2026-01-01" }, { done_at: null, due_on: "2026-01-01" }, { done_at: null, due_on: "2027-01-01" }, { done_at: null, due_on: null }], "2026-06-01")).toEqual({ done: 1, total: 4, overdue: 1 });
  });
  it("measurable goals derive progress; objectives roll up their key results", () => {
    expect(goalProgress({ start_value: 0, target_value: 200, current_value: 50, progress: 0 })).toBe(25);
    expect(goalProgress({ start_value: 100, target_value: 50, current_value: 75, progress: 0 })).toBe(50);
    expect(goalProgress({ start_value: null, target_value: null, current_value: null, progress: 140 })).toBe(100);
    expect(rollupProgress([{ start_value: 0, target_value: 10, current_value: 10, progress: 0 }, { start_value: null, target_value: null, current_value: null, progress: 0 }], 99)).toBe(50);
    expect(rollupProgress([], 42)).toBe(42);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ query: vi.fn(), send: vi.fn(), loadContact: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: vi.fn(async () => null), isUndefinedColumn: (e: { code?: string }) => e?.code === "42703" }));
vi.mock("@/lib/marketing/send", () => ({ sendMarketingMessage: m.send, loadContact: m.loadContact }));
vi.mock("@/lib/i18n/public-server", () => ({ getRecipientI18n: async () => ({ locale: "en", tag: "en-US" }) }));

import { listDueBack } from "../due-back";
import { DUE_BACK_WINDOW_DAYS, daysOverdue, isDueBack } from "../due-back-pure";
import { sendDueBack } from "../due-back-send";

const NOW = new Date("2026-12-20T12:00:00Z");
const row = (over: Record<string, unknown> = {}) => ({
  id: "b1", contact_id: "c1", booking_type_id: "t1", starts_at: "2026-11-01T10:00:00Z", rebook_reminded_at: null, full_name: "Ana Diaz", email: "ana@example.com", phone: null,
  service: "Cut *and* [colour]", slug: "cut", active: true, rebook_after_days: 42, timezone: "UTC", ...over,
});
/** The list answers with `rows`; the claim finds the visit free unless `taken`. */
function db(rows: unknown[], taken = false) {
  m.query.mockImplementation(async (sql: string) => {
    if (/^SELECT/.test(sql.trim())) return rows;
    if (/rebook_reminded_at IS NULL RETURNING/.test(sql)) return taken ? [] : [{ id: "b1" }];
    return [];
  });
}
const released = () => m.query.mock.calls.filter(([s]) => /SET rebook_reminded_at = NULL/.test(String(s)));

beforeEach(() => {
  m.query.mockReset();
  m.send.mockReset().mockResolvedValue({ ok: true, outboxId: "o1" });
  m.loadContact.mockReset().mockResolvedValue({ id: "c1", full_name: "Ana Diaz", email: "ana@example.com", phone: null, company: null });
});

describe("when somebody is due", () => {
  it("counts calendar days in the calendar's own time zone", () => {
    // 23:30 on 1 Nov in New York is already 2 Nov in UTC.
    const visit = "2026-11-02T04:30:00Z";
    expect(daysOverdue(visit, 7, new Date("2026-11-08T14:00:00Z"), "America/New_York")).toBe(0);
    expect(daysOverdue(visit, 7, new Date("2026-11-08T14:00:00Z"), "UTC")).toBe(-1);
  });
  it("starts on the day itself and stops after the window", () => {
    expect([isDueBack(-1), isDueBack(0), isDueBack(DUE_BACK_WINDOW_DAYS), isDueBack(DUE_BACK_WINDOW_DAYS + 1)]).toEqual([false, true, true, false]);
  });
});

describe("the list", () => {
  it("asks only for visits that happened, in this workspace, with nothing booked after", async () => {
    db([row(), row({ id: "early", starts_at: "2026-11-09T10:00:00Z" })]);
    const people = await listDueBack("org-1", { now: NOW });
    expect(people.map((p) => [p.booking_id, p.days_overdue])).toEqual([["b1", 7]]);
    const [sql, params] = m.query.mock.calls[0];
    expect(params[0]).toBe("org-1");
    expect(sql).toMatch(/b\.status IN \('confirmed', 'completed'\)/);
    expect(sql).toMatch(/NOT EXISTS/);
    expect(sql).toMatch(/p\.deleted_at IS NULL/);
  });
  it("is empty before the database has the new column", async () => {
    m.query.mockRejectedValueOnce(Object.assign(new Error("column missing"), { code: "42703" }));
    expect(await listDueBack("org-1", { now: NOW })).toEqual([]);
  });
});

describe("asking people to book again", () => {
  it("claims the visit, then sends the booking link through the marketing path", async () => {
    db([row()]);
    const r = await sendDueBack("org-1", "my-salon", ["b1", "b1"], NOW);
    expect(r).toEqual({ sent: [{ booking_id: "b1", name: "Ana Diaz" }], skipped: [] });
    expect(m.send).toHaveBeenCalledTimes(1);
    const input = m.send.mock.calls[0][1];
    expect(input.skipConsent).toBeUndefined();
    expect(input.subject).toBe("Time to book your next Cut and colour?");
    expect(input.body_md).toContain("/book/my-salon/cut)");
    expect(input.body_md).toContain("Hi {{first_name}},");
    expect(input.body_md).toContain("]({{unsubscribe_url}})");
    expect(released()).toHaveLength(0);
  });
  it("gives the visit back and says why when the person may not be written to", async () => {
    db([row()]);
    m.send.mockResolvedValue({ ok: false, reason: "no_consent" });
    expect((await sendDueBack("org-1", "s", ["b1"], NOW)).skipped).toEqual([{ booking_id: "b1", name: "Ana Diaz", reason: "no_consent" }]);
    expect(released()).toHaveLength(1);
    m.send.mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await sendDueBack("org-1", "s", ["b1"], NOW)).skipped[0].reason).toBe("failed");
    expect(released()).toHaveLength(2);
  });
  it("never sends twice for one visit", async () => {
    db([row({ rebook_reminded_at: "2026-12-19T10:00:00Z" })]);
    expect((await sendDueBack("org-1", "s", ["b1"], NOW)).skipped[0].reason).toBe("already_asked");
    db([row()], true);
    expect((await sendDueBack("org-1", "s", ["b1"], NOW)).skipped[0].reason).toBe("already_asked");
    expect(m.send).not.toHaveBeenCalled();
  });
  it("leaves out people who are no longer due and types whose booking page is off", async () => {
    db([row({ active: false })]);
    const r = await sendDueBack("org-1", "s", ["b1", "gone"], NOW);
    expect(r.skipped.map((s) => s.reason)).toEqual(["booking_off", "not_due"]);
    expect(m.send).not.toHaveBeenCalled();
  });
});

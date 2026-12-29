import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), enqueue: vi.fn(), issue: vi.fn(), optedOut: vi.fn(), emit: vi.fn() }));
vi.mock("@/lib/dsql", () => ({
  query: m.query, queryOne: m.queryOne, withRetry: (f: () => unknown) => f(), transaction: vi.fn(),
  isUndefinedColumn: (e: unknown) => e instanceof Error && /does not exist/.test(e.message),
}));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: m.enqueue }));
vi.mock("@/lib/notifications/optouts", () => ({ optedOutOf: m.optedOut }));
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: m.issue }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: m.emit, EVENT_TYPES: [] }));
vi.mock("@/lib/inventory/stock", () => ({ releaseForQuote: vi.fn() }));
vi.mock("@/lib/docs/numbering", () => ({ nextDocNumber: vi.fn() }));
vi.mock("@/lib/i18n/public-server", async () => {
  const { getI18n } = await vi.importActual<typeof import("@/lib/i18n/public")>("@/lib/i18n/public");
  return { getRecipientI18n: async () => getI18n("en", { scope: "all" }) };
});

import { dueFollowupStep, sendQuoteFollowups, setFollowupsStopped, withFollowups } from "../quote-followups";
import { sendQuote } from "../quotes";
import { toBillingSettings } from "../settings";

const NOW = new Date("2026-12-29T10:00:00.000Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const on = JSON.stringify({ quote_followups_enabled: true, quote_followup_days: [3, 7] });

interface Row { id: string; count: number | null; status: string; [k: string]: unknown }
const row = (over: Partial<Row> = {}): Row => ({
  id: "q1", user_id: "org", number: "Q-1", currency: "USD", total_minor: "12500", valid_until: null, sent: ago(3.5), followup_count: null, last_followup_at: null,
  contact_id: "c1", contact_name: "Ana", contact_email: "ana@x.io", settings: on, business: "Acme", count: null, status: "sent", ...over,
});

/** The candidate read returns `rows`; a claim succeeds once per count, as the database would decide it. */
function database(rows: Row[]) {
  const counts = new Map(rows.map((r) => [r.id, Number(r.followup_count ?? 0)]));
  m.query.mockImplementation(async (sql: string, p: unknown[]) => {
    if (/FROM quotes q/.test(sql)) return p[0] === "" ? rows : [];
    if (/COALESCE\(followup_count, 0\) = \$5/.test(sql)) {
      if (counts.get(p[0] as string) !== p[4]) return [];
      counts.set(p[0] as string, p[2] as number);
      return [{ id: p[0] }];
    }
    if (/followup_count = \$5 AND last_followup_at/.test(sql)) counts.set(p[0] as string, p[2] as number);
    return [];
  });
  return counts;
}

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.queryOne.mockResolvedValue(null);
  m.optedOut.mockResolvedValue(false);
  m.issue.mockResolvedValue({ url: "https://app/p/q/tok", path: "/p/q/tok", token: "tok" });
  m.enqueue.mockResolvedValue("n1");
  m.emit.mockResolvedValue(undefined);
});

describe("which follow-up is due", () => {
  it("counts days from the send and never repeats a step", () => {
    expect(dueFollowupStep(ago(2.9), NOW, 0, [3, 7])).toBe(0);
    expect(dueFollowupStep(ago(3), NOW, 0, [3, 7])).toBe(1);
    expect(dueFollowupStep(ago(4), NOW, 1, [3, 7])).toBe(0);
    expect(dueFollowupStep(ago(7), NOW, 1, [7, 3])).toBe(2);
    expect(dueFollowupStep(ago(8), NOW, 2, [3, 7])).toBe(0);
  });
  it("skips to the latest step, and lets old quotes be when follow-ups are first turned on", () => {
    expect(dueFollowupStep(ago(8), NOW, 0, [3, 7])).toBe(2);
    expect(dueFollowupStep(ago(6.5), NOW, 0, [3, 7])).toBe(0);
    expect(dueFollowupStep(ago(40), NOW, 0, [3, 7])).toBe(0);
  });
});

describe("settings", () => {
  it("are off by default, and only a real true turns them on", () => {
    expect(toBillingSettings({})).toMatchObject({ quote_followups_enabled: false, quote_followup_days: [3, 7] });
    expect(toBillingSettings({ quote_followups_enabled: "yes" }).quote_followups_enabled).toBe(false);
    expect(toBillingSettings({ quote_followup_days: [9, 0, 2, 2, 99, "x"] }).quote_followup_days).toEqual([2, 9]);
  });
});

describe("sending follow-ups", () => {
  it("emails the address the quote was last sent to, with a new link bound to it and the end date", async () => {
    database([row({ valid_until: "2027-01-05T00:00:00Z" })]);
    m.queryOne.mockResolvedValue({ recipient: "boss@x.io" });
    expect(await sendQuoteFollowups(100, NOW)).toEqual({ scanned: 1, sent: 1, skipped: 0 });
    expect(m.issue).toHaveBeenCalledWith("org", "quote", "q1", 60, { recipient: "boss@x.io" });
    const mail = m.enqueue.mock.calls[0][1];
    expect(mail).toMatchObject({ channel: "email", recipient: "boss@x.io", subject: "Your quote Q-1 from Acme", data: { kind: "quote_followup", step: 1 } });
    expect(mail.body).toContain("https://app/p/q/tok");
    expect(mail.body).toContain("valid until");
    expect(mail.body).not.toMatch(/\{\w+\}/);
  });

  it("falls back to the customer's own email", async () => {
    database([row()]);
    await sendQuoteFollowups(100, NOW);
    expect(m.enqueue.mock.calls[0][1].recipient).toBe("ana@x.io");
    expect(m.enqueue.mock.calls[0][1].body).toContain("Ana");
  });

  it("asks only for open, unexpired, not stopped quotes in workspaces that turned it on", async () => {
    database([]);
    await sendQuoteFollowups(100, NOW);
    const sql = String(m.query.mock.calls[0][0]);
    for (const part of ["q.status IN ('sent', 'viewed')", "q.valid_until > $4", '"quote_followups_enabled":true', "q.followups_stopped, FALSE) = FALSE", "q.last_followup_at < $5"]) expect(sql).toContain(part);
    expect(m.query.mock.calls[0][1][4]).toBe(new Date(NOW.getTime() - 20 * 3_600_000).toISOString());
  });

  it("leaves quotes alone that were already turned into an invoice, also when that happens during the run", async () => {
    database([row()]);
    await sendQuoteFollowups(100, NOW);
    const [read, claim] = ["FROM quotes q", "UPDATE quotes SET followup_count"].map((part) => m.query.mock.calls.map((c) => String(c[0])).find((s) => s.includes(part)));
    expect(read).toContain("NOT EXISTS (SELECT 1 FROM invoices qi WHERE qi.quote_id = q.id AND qi.user_id = q.user_id AND qi.status <> 'void')");
    expect(claim).toContain("NOT EXISTS (SELECT 1 FROM invoices qi WHERE qi.quote_id = quotes.id");
  });

  it("sends nothing when the workspace has it off, or the customer opted out or has no address", async () => {
    database([row({ settings: "{}" })]);
    expect((await sendQuoteFollowups(100, NOW)).sent).toBe(0);
    database([row()]);
    m.optedOut.mockResolvedValue(true);
    expect(await sendQuoteFollowups(100, NOW)).toMatchObject({ sent: 0, skipped: 1 });
    m.optedOut.mockResolvedValue(false);
    database([row({ contact_email: null })]);
    expect(await sendQuoteFollowups(100, NOW)).toMatchObject({ sent: 0, skipped: 1 });
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("two runs at the same moment send once", async () => {
    database([row()]);
    const [a, b] = await Promise.all([sendQuoteFollowups(100, NOW), sendQuoteFollowups(100, NOW)]);
    expect(a.sent + b.sent).toBe(1);
    expect(m.enqueue).toHaveBeenCalledTimes(1);
  });

  it("gives the step back when the email could not be queued, and carries on with the next quote", async () => {
    const counts = database([row(), row({ id: "q2", number: "Q-2" })]);
    m.enqueue.mockRejectedValueOnce(new Error("queue full"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await sendQuoteFollowups(100, NOW)).sent).toBe(1);
    expect(counts.get("q1")).toBe(0);
    expect(counts.get("q2")).toBe(1);
    spy.mockRestore();
  });

  it("sends nothing before the migration, and says why", async () => {
    m.query.mockRejectedValue(new Error('column "last_sent_at" does not exist'));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendQuoteFollowups(100, NOW)).toEqual({ scanned: 0, sent: 0, skipped: 0 });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(await withFollowups("org", [{ id: "q1" }])).toEqual([{ id: "q1", followup_count: 0, followups_stopped: false }]);
    await expect(setFollowupsStopped("org", "q1", true)).rejects.toThrow(/database update/);
  });
});

describe("sending a quote again", () => {
  const joined = { id: "q1", user_id: "org", contact_id: null, number: "Q-1", status: "expired", currency: "USD", subtotal_minor: 1, tax_minor: 0, total_minor: 1, valid_until: null, current_version: 1, contact_name: "Ana", contact_email: "ana@x.io", items: JSON.stringify([{ description: "Work", qty: 1, unit_minor: 1 }]) };
  it("starts the follow-ups over and reopens a quote that ran out", async () => {
    m.queryOne.mockResolvedValue(joined);
    m.query.mockResolvedValue([]);
    await sendQuote("org", "q1");
    const sql = String(m.query.mock.calls.find(([s]) => /UPDATE quotes/.test(String(s)))![0]);
    expect(sql).toContain("last_sent_at = NOW(), followup_count = 0, last_followup_at = NULL");
    expect(sql).toMatch(/status = 'expired' AND \(valid_until IS NULL OR valid_until > NOW\(\)\)/);
  });
  it("still sends when the new columns are missing", async () => {
    m.queryOne.mockResolvedValue(joined);
    m.query.mockImplementation(async (s: string) => { if (s.includes("last_sent_at")) throw new Error('column "last_sent_at" does not exist'); return []; });
    await sendQuote("org", "q1");
    expect(m.enqueue).toHaveBeenCalledTimes(1);
  });
});

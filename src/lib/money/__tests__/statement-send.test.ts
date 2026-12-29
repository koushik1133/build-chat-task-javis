import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), enqueue: vi.fn(), issue: vi.fn(), optedOut: vi.fn(), scope: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/dsql", () => ({
  query: m.query, queryOne: m.queryOne, withRetry: (f: () => unknown) => f(), transaction: vi.fn(),
  isUndefinedColumn: (e: unknown) => e instanceof Error && /does not exist/.test(e.message),
}));
vi.mock("@/lib/auth/scope", async () => ({ ...(await vi.importActual<typeof import("@/lib/auth/scope")>("@/lib/auth/scope")), requireScope: m.scope }));
vi.mock("@/lib/audit", () => ({ recordAudit: m.audit }));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: m.enqueue }));
vi.mock("@/lib/notifications/optouts", () => ({ optedOutOf: m.optedOut }));
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: m.issue, appOrigin: () => "https://app" }));
vi.mock("@/lib/i18n/public-server", async () => {
  const { getI18n } = await vi.importActual<typeof import("@/lib/i18n/public")>("@/lib/i18n/public");
  return { getRecipientI18n: async () => getI18n("en", { scope: "all" }) };
});

import { groupOwing, listOwing, MAX_STATEMENTS, sendStatement, sendStatements, type OwingRow } from "../statement-send";
import { batchMessage, chooseAllOwing, MAX_CHOSEN } from "@/components/billing/statements";
import { GET, POST } from "@/app/api/billing/statements/route";
import { POST as postOne } from "@/app/api/crm/contacts/[id]/statement/route";

const NOW = new Date("2026-12-29T10:00:00.000Z");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const owing = (over: Partial<OwingRow> = {}): OwingRow => ({ contact_id: A, full_name: "Ana", company: null, email: "ana@x.io", opted_out: false, last_statement_sent_at: null, currency: "USD", owed: "5000", invoices: "2", overdue: "1", oldest_due_at: "2026-12-01T00:00:00Z", ...over });

/** One workspace ("org") with these customers and what they owe; claims work as the database would decide them. */
function database(contacts: Array<{ id: string; full_name: string; email: string | null }>, rows: OwingRow[]) {
  const claimed = new Set<string>();
  m.queryOne.mockImplementation(async (sql: string, p: unknown[]) => (/FROM crm_contacts/.test(sql) ? (p[1] === "org" ? contacts.find((c) => c.id === p[0]) ?? null : null) : { name: "Acme" }));
  m.query.mockImplementation(async (sql: string, p: unknown[]) => {
    if (/AS contact_id/.test(sql)) return rows.filter((r) => p.length < 3 || r.contact_id === p[2]);
    if (/last_statement_sent_at < \$4/.test(sql)) {
      if (claimed.has(p[0] as string)) return [];
      claimed.add(p[0] as string);
      return [{ id: p[0] }];
    }
    if (/last_statement_sent_at = \$4/.test(sql)) claimed.delete(p[0] as string);
    return [];
  });
  return claimed;
}
const ana = { id: A, full_name: "Ana", email: "ana@x.io" };
const ben = { id: B, full_name: "Ben", email: null };

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.optedOut.mockResolvedValue(false);
  m.issue.mockResolvedValue({ token: "tok", url: "https://app/p/portal/tok", path: "/p/portal/tok" });
  m.enqueue.mockResolvedValue("n1");
  m.scope.mockResolvedValue({ dataId: "org", userId: "u", can: () => true });
});

describe("who owes", () => {
  it("adds up per customer and currency, longest overdue first, and says who cannot be emailed", () => {
    const list = groupOwing(
      [
        owing({ contact_id: B, full_name: "Ben", email: " ", oldest_due_at: null }),
        owing({ currency: "USD" }),
        owing({ currency: "EUR", owed: "700", invoices: 1, overdue: 0, oldest_due_at: "2026-11-01T00:00:00Z" }),
        owing({ contact_id: "c", full_name: "Cy", opted_out: true }),
        owing({ contact_id: "d", full_name: "Di", last_statement_sent_at: new Date(NOW.getTime() - 3_600_000) }),
      ],
      NOW
    );
    expect(list.map((c) => [c.name, c.blocked])).toEqual([["Ana", null], ["Cy", "opted_out"], ["Di", "sent_recently"], ["Ben", "no_email"]]);
    expect(list[0].owed.map((o) => [o.currency, o.owed_minor])).toEqual([["EUR", 700], ["USD", 5000]]);
    expect(list[0].oldest_due_at).toBe("2026-11-01T00:00:00.000Z");
  });

  it("leaves out what the reminders leave out, and deleted customers", async () => {
    database([ana], [owing()]);
    await listOwing("org", NOW);
    const sql = String(m.query.mock.calls[0][0]);
    for (const part of ["i.status IN ('sent', 'partially_paid', 'overdue')", "refunded_minor, 0) > 0", "uo.status = 'pending_payment'", "c.deleted_at IS NULL", "w.owed > 0"]) expect(sql).toContain(part);
  });

  it("still lists before the new column exists", async () => {
    m.query.mockRejectedValueOnce(new Error('column "last_statement_sent_at" does not exist')).mockResolvedValueOnce([owing()]);
    expect((await listOwing("org", NOW)).customers).toHaveLength(1);
  });
});

describe("sending a statement", () => {
  it("emails the address on record the amount per currency, the late invoices and a portal link", async () => {
    database([ana], [owing(), owing({ currency: "EUR", owed: "700", invoices: 1, overdue: 0 })]);
    expect(await sendStatement("org", A, NOW)).toEqual({ ok: true, to: "ana@x.io", name: "Ana" });
    expect(m.issue).toHaveBeenCalledWith("org", "portal", A, 14, { recipient: "ana@x.io" });
    const mail = m.enqueue.mock.calls[0][1];
    expect(mail).toMatchObject({ recipient: "ana@x.io", subject: "Your account with Acme", data: { kind: "statement", contact_id: A } });
    expect(mail.body).toContain("https://app/p/c/tok");
    expect(mail.body).toContain("(open invoices: 2)");
    expect(mail.body).toContain("past their due date: 1");
    expect(mail.body).not.toMatch(/\{\w+\}/);
  });

  it("refuses another workspace's customer, nothing owing, no email and an opt-out", async () => {
    database([ana, ben], [owing(), owing({ contact_id: B, email: null })]);
    expect(await sendStatement("other", A, NOW)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await sendStatement("org", B, NOW)).toMatchObject({ ok: false, reason: "no_email" });
    m.optedOut.mockResolvedValue(true);
    expect(await sendStatement("org", A, NOW)).toMatchObject({ ok: false, reason: "opted_out" });
    database([ana], []);
    expect(await sendStatement("org", A, NOW)).toMatchObject({ ok: false, reason: "nothing_owing" });
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("two people pressing Send at once make one email", async () => {
    database([ana], [owing()]);
    const r = await Promise.all([sendStatement("org", A, NOW), sendStatement("org", A, NOW)]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(r.find((x) => !x.ok)).toMatchObject({ reason: "sent_recently" });
    expect(m.enqueue).toHaveBeenCalledTimes(1);
  });

  it("frees the customer again when the email could not be queued", async () => {
    const claimed = database([ana], [owing()]);
    m.enqueue.mockRejectedValueOnce(new Error("queue full"));
    await expect(sendStatement("org", A, NOW)).rejects.toThrow("queue full");
    expect(claimed.size).toBe(0);
  });

  it("a batch reports who was sent one and who was not", async () => {
    database([ana, ben], [owing(), owing({ contact_id: B, full_name: "Ben", email: null })]);
    const out = await sendStatements("org", [A, B, A], NOW);
    expect(out.sent.map((s) => s.contact_id)).toEqual([A]);
    expect(out.skipped).toMatchObject([{ contact_id: B, reason: "no_email" }]);
    expect(batchMessage(out, [])).toBe("Statement emailed to 1 customer. Not sent: Ben: This customer has no email address.");
  });
});

describe("the dialog's choices", () => {
  it("chooses only customers who can be emailed, up to what the server takes", () => {
    expect(MAX_CHOSEN).toBe(MAX_STATEMENTS);
    const many = groupOwing([owing({ contact_id: "x", email: null }), ...Array.from({ length: 60 }, (_, i) => owing({ contact_id: `c${i}` }))], NOW);
    expect(chooseAllOwing(many)).toHaveLength(50);
    expect(chooseAllOwing(many)).not.toContain("x");
  });
});

describe("routes", () => {
  const post = (body: unknown) => POST(new NextRequest("http://x/api/billing/statements", { method: "POST", body: JSON.stringify(body) }));
  const one = (id: string) => postOne(new NextRequest(`http://x/api/crm/contacts/${id}/statement`, { method: "POST" }), { params: Promise.resolve({ id }) });

  it("ask for billing edit, and also need the customers area", async () => {
    database([ana], [owing()]);
    expect((await post({ contact_ids: [A] })).status).toBe(200);
    expect(m.scope).toHaveBeenCalledWith({ area: "billing", edit: true });
    expect(m.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "send", entity: "statement", entityId: A }));
    m.enqueue.mockClear();
    m.scope.mockResolvedValue({ dataId: "org", userId: "u", can: (area: string) => area !== "crm" });
    expect((await post({ contact_ids: [A] })).status).toBe(403);
    expect((await one(A)).status).toBe(403);
    expect((await GET()).status).toBe(403);
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("refuse a view-only role", async () => {
    const { ScopeError } = await vi.importActual<typeof import("@/lib/auth/scope")>("@/lib/auth/scope");
    m.scope.mockRejectedValue(new ScopeError("FORBIDDEN", "no"));
    expect((await post({ contact_ids: [A] })).status).toBe(403);
    expect((await one(A)).status).toBe(403);
  });

  it("take only real ids, at most fifty, and no typed address", async () => {
    expect((await post({ contact_ids: ["x"] })).status).toBe(400);
    expect((await post({ contact_ids: [] })).status).toBe(400);
    expect((await post({ contact_ids: Array(51).fill(A) })).status).toBe(400);
    expect((await post({ contact_ids: [A], to: "me@evil.io" })).status).toBe(400);
    expect((await one("nope")).status).toBe(404);
  });

  it("the single send explains a refusal", async () => {
    database([ana], []);
    const res = await one(A);
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toBe("This customer has no open invoices to pay.");
  });
});

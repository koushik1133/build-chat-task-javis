/** Limits on what a stranger can do to a business and its customers: guessing quote codes and flooding an inbox. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("limits for strangers", () => {
  let org: TestOrg;
  beforeAll(async () => { org = await createTestOrg("limits"); setScope(org); });
  afterAll(async () => { await cleanupDataIds([org.dataId]); });

  async function pendingCode(quoteId: string, email: string, code: string) {
    const { hashOtp } = await import("@/lib/money/acceptance");
    await sql(`DELETE FROM quote_acceptances WHERE quote_id = $1`, [quoteId]);
    await sql(`INSERT INTO quote_acceptances (id, quote_id, version, otp_hash, otp_expires_at, otp_attempts, accepted_email, purpose) VALUES ($1, $2, 1, $3, NOW() + INTERVAL '10 minutes', 0, $4, 'accept')`, [randomUUID(), quoteId, hashOtp(quoteId, email, code, "accept"), email]);
  }

  it("counts guesses sent at the same moment one by one, and carries on counting across codes", async () => {
    const { OTP_TRIES_PER_DAY, verifyOtp } = await import("@/lib/money/acceptance");
    const quoteId = randomUUID(), email = "ada@example.test";
    const guess = (code: string) => verifyOtp(quoteId, email, code, "accept", 1).then(() => "right", (e: Error) => e.message);
    await pendingCode(quoteId, email, "123456");
    const first = await Promise.all(Array.from({ length: 12 }, (_, i) => guess(String(900000 + i))));
    expect(first.filter((m) => m === "Incorrect verification code")).toHaveLength(5);
    expect(await guess("123456")).toMatch(/Too many attempts/);
    let compared = 5;
    for (let round = 0; round < 8; round++) {
      await pendingCode(quoteId, email, "123456");
      for (let i = 0; i < 5; i++) if ((await guess("000000")) === "Incorrect verification code") compared += 1;
    }
    expect(compared).toBeLessThanOrEqual(OTP_TRIES_PER_DAY);
    await sql(`DELETE FROM quote_acceptances WHERE quote_id = $1`, [quoteId]);
  });

  it("the right code still works", async () => {
    const { verifyOtp } = await import("@/lib/money/acceptance");
    const quoteId = randomUUID();
    await pendingCode(quoteId, "bob@example.test", "654321");
    expect((await verifyOtp(quoteId, "bob@example.test", "654321", "accept", 1)).id).toBeTruthy();
    await sql(`DELETE FROM quote_acceptances WHERE quote_id = $1`, [quoteId]);
  });

  it("one address gets a handful of booking emails an hour, however many slots are booked and freed", async () => {
    const types = await import("@/app/api/calendar/booking-types/route"), cal = await import("@/app/api/calendar/route"), book = await import("@/app/api/book/[org]/[type]/route");
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })) }, expect: 200 });
    await api(types.POST, "/api/calendar/booking-types", { json: { name: "Visit", slug: "visit", duration_minutes: 30, active: true }, expect: 201 });
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) {
      const r = await api(book.POST, `/api/book/${org.slug}/visit`, { json: { name: "x", email: "victim@example.test", startsAt: `${day}T${String(9 + i).padStart(2, "0")}:00:00Z` }, params: { org: org.slug, type: "visit" }, headers: { "x-forwarded-for": `198.51.100.${i}` } });
      statuses.push(r.status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 201, 429, 429, 429]);
    const sent = await sqlOne<{ n: string }>(`SELECT COUNT(*) AS n FROM notification_outbox WHERE user_id = $1 AND recipient = 'victim@example.test'`, [org.dataId]);
    expect(Number(sent?.n)).toBeLessThanOrEqual(6);
  });

  it("an invoice cannot point at a quote that is not the account's own", async () => {
    const { createInvoice } = await import("@/lib/money/invoices");
    await expect(createInvoice(org.dataId, { quote_id: randomUUID(), items: [{ description: "x", qty: 1, unit_minor: 100, tax_rate_bp: 0 }] })).rejects.toThrow("Quote not found");
  });
});

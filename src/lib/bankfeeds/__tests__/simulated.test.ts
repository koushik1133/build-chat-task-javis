import { describe, expect, it } from "vitest";
import { simulatedAllowed, simulatedDay, simulatedProvider } from "@/lib/bankfeeds/simulated";

describe("simulated bank", () => {
  it("is off in production unless it is turned on", () => {
    expect(simulatedAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(simulatedAllowed({ NODE_ENV: "production", BANK_FEEDS_ALLOW_SIMULATED: "true" })).toBe(true);
    expect(simulatedAllowed({ NODE_ENV: "development" })).toBe(true);
  });
  it("gives the same lines for the same day and respects the currency's minor units", () => {
    const days = Array.from({ length: 20 }, (_, i) => `2026-03-${String(i + 1).padStart(2, "0")}`);
    const a = days.flatMap((d) => simulatedDay("acct", d, "USD"));
    expect(a.length).toBeGreaterThan(0);
    expect(days.flatMap((d) => simulatedDay("acct", d, "USD"))).toEqual(a);
    expect(new Set(a.map((t) => t.external_id)).size).toBe(a.length);
    const jpy = days.flatMap((d) => simulatedDay("acct", d, "JPY"));
    expect(jpy.map((t) => t.amount_minor * 100)).toEqual(a.map((t) => t.amount_minor));
  });
  it("pages forward from the cursor and never returns today", async () => {
    const made = await simulatedProvider.connect({ institution_id: "sim_first", org_ref: "o", currency: "EUR" });
    expect(made.accounts.every((x) => x.currency === "EUR" && (x.mask ?? "").length <= 4)).toBe(true);
    const args = { external_id: made.accounts[0].external_id, currency: "EUR", start_date: "2026-01-01", today: "2026-02-15" };
    const p1 = await simulatedProvider.transactions(made.access_token, { ...args, cursor: null });
    expect(p1).toMatchObject({ has_more: true, cursor: "2026-01-31" });
    const p2 = await simulatedProvider.transactions(made.access_token, { ...args, cursor: p1.cursor });
    expect(p2).toMatchObject({ has_more: false, cursor: "2026-02-14" });
    expect([...p1.transactions, ...p2.transactions].every((t) => t.posted_at < "2026-02-15")).toBe(true);
    const p3 = await simulatedProvider.transactions(made.access_token, { ...args, cursor: p2.cursor });
    expect(p3).toMatchObject({ transactions: [], has_more: false, cursor: "2026-02-14" });
    await expect(simulatedProvider.transactions("wrong", { ...args, cursor: null })).rejects.toMatchObject({ code: "reauth" });
  });
});

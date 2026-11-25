import { describe, expect, it, vi } from "vitest";
import { businessSteps, runBusinessSweeps } from "@/lib/cron/business-sweeps";

describe("runBusinessSweeps", () => {
  it("keeps going after a step fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const after = vi.fn(async () => undefined);
    const r = await runBusinessSweeps([
      { name: "bad", run: async () => { throw new Error("boom"); } },
      { name: "good", run: after },
    ]);
    expect(r).toEqual({ ran: 1, failed: 1, skipped: 0 });
    expect(after).toHaveBeenCalledOnce();
    err.mockRestore();
  });

  it("stops starting steps once the budget is spent", async () => {
    let t = 0;
    const late = vi.fn(async () => undefined);
    const r = await runBusinessSweeps(
      [{ name: "slow", run: async () => { t = 100; } }, { name: "late", run: late }],
      { budgetMs: 50, now: () => t }
    );
    expect(r).toEqual({ ran: 1, failed: 0, skipped: 1 });
    expect(late).not.toHaveBeenCalled();
  });

  it("runs slow reminders only on the hourly slot, with unique names", () => {
    const tick = businessSteps(false).map((s) => s.name);
    const hourly = businessSteps(true).map((s) => s.name);
    expect(tick).toContain("ledger");
    expect(tick).not.toContain("contracts");
    expect(hourly).toEqual(expect.arrayContaining([...tick, "contracts", "spend", "asset_depreciation"]));
    expect(new Set(hourly).size).toBe(hourly.length);
  });
});

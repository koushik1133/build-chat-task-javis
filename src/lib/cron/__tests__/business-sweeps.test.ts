import { describe, expect, it, vi } from "vitest";
import { businessSteps, runBusinessSweeps, type SweepState, type SweepStep } from "@/lib/cron/business-sweeps";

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

  it("throttles slow reminders, keeps the ledger on every tick, unique names", () => {
    const steps = businessSteps();
    const tick = steps.filter((s) => !s.everyMs).map((s) => s.name);
    const hourly = steps.filter((s) => s.everyMs).map((s) => s.name);
    expect(tick).toContain("ledger");
    expect(hourly).toEqual(expect.arrayContaining(["contracts", "spend", "asset_depreciation"]));
    expect(new Set(steps.map((s) => s.name)).size).toBe(steps.length);
  });

  it("finishes cut-off till voids and refunds every five minutes", () => {
    for (const name of ["pos_voids", "pos_refunds"]) expect(businessSteps().find((s) => s.name === name)?.everyMs).toBe(5 * 60 * 1000);
  });

  it("seats class enrolments once a day", () => {
    const step = businessSteps().find((s) => s.name === "class_enrolments");
    expect(step?.everyMs).toBe(24 * 60 * 60 * 1000);
  });

  function memoryStore(initial: SweepState = {}) {
    let state = initial;
    return { store: { load: async () => state, save: async (s: SweepState) => { state = JSON.parse(JSON.stringify(s)) as SweepState; } }, get: () => state };
  }

  it("a slow early step does not starve the later ones: the next tick starts where this one stopped", async () => {
    let t = 0;
    const calls: string[] = [];
    const step = (name: string, ms: number): SweepStep => ({ name, run: async () => { calls.push(name); t += ms; } });
    const steps = [step("slow", 100), step("mid", 1), step("ledger", 1)];
    const m = memoryStore();
    for (let i = 0; i < 2; i++) await runBusinessSweeps(steps, { budgetMs: 50, now: () => t, store: m.store });
    expect(calls).toEqual(["slow", "mid", "ledger", "slow"]);
  });

  it("a step that never returns (request killed) is skipped past on the next tick", async () => {
    const m = memoryStore();
    const ledger = vi.fn(async () => undefined);
    const steps: SweepStep[] = [{ name: "hang", run: () => new Promise(() => undefined) }, { name: "ledger", run: ledger }];
    void runBusinessSweeps(steps, { store: m.store });
    await vi.waitFor(() => expect(m.get().next).toBe("ledger"));
    void runBusinessSweeps(steps, { store: m.store });
    await vi.waitFor(() => expect(ledger).toHaveBeenCalledOnce());
  });

  it("a throttled step keeps its slot when skipped or failed and uses it only on success", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let t = 1_000;
    let fail = true;
    let cost = 100;
    const hourly = vi.fn(async () => { if (fail) throw new Error("x"); });
    const steps: SweepStep[] = [{ name: "slow", run: async () => { t += cost; } }, { name: "h", everyMs: 3_600_000, run: hourly }];
    const m = memoryStore();
    await runBusinessSweeps(steps, { budgetMs: 50, now: () => t, store: m.store }); // skipped for time
    cost = 1;
    await runBusinessSweeps(steps, { budgetMs: 50, now: () => t, store: m.store }); // failed
    fail = false;
    await runBusinessSweeps(steps, { budgetMs: 50, now: () => t, store: m.store }); // succeeds
    await runBusinessSweeps(steps, { budgetMs: 50, now: () => t, store: m.store }); // throttled
    expect(hourly).toHaveBeenCalledTimes(2);
    t += 3_600_000;
    await runBusinessSweeps(steps, { budgetMs: 50, now: () => t, store: m.store });
    expect(hourly).toHaveBeenCalledTimes(3);
    err.mockRestore();
  });
});

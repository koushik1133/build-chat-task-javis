import { describe, expect, it, vi } from "vitest";
import { runAll } from "../run-all";
import { runBusinessSweeps, type SweepState } from "../business-sweeps";

describe("runAll", () => {
  it("runs every part, also after one that fails, and then reports the failure", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ran: string[] = [];
    await expect(runAll("x", { a: async () => void ran.push("a"), b: async () => { throw new Error("no"); }, c: async () => void ran.push("c") })).rejects.toThrow("x: b failed");
    expect(ran).toEqual(["a", "c"]);
    expect(await runAll("x", { a: async () => 1, b: async () => "2" })).toEqual({ a: 1, b: "2" });
    log.mockRestore();
  });

  it("a throttled step built on it is tried again on the next tick", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let state: SweepState = {};
    const store = { load: async () => state, save: async (s: SweepState) => { state = s; } };
    let fail = true;
    const second = vi.fn(async () => 1);
    const step = { name: "s", everyMs: 3_600_000, run: () => runAll("s", { first: async () => { if (fail) throw new Error("down"); }, second }) };
    expect(await runBusinessSweeps([step], { store })).toMatchObject({ failed: 1 });
    fail = false;
    expect(await runBusinessSweeps([step], { store })).toMatchObject({ ran: 1 });
    expect(await runBusinessSweeps([step], { store })).toMatchObject({ ran: 0 });
    expect(second).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
});

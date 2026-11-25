import { describe, expect, it } from "vitest";
import { distanceMetres, evaluateLocation, locationGate, netMinutes, resolveFix, shortName } from "@/lib/timeclock/pure";

const depot = { label: "Depot", lat: 51.5, lng: -0.12, radius_m: 100 };

describe("location check", () => {
  it("measures distance and stores no coordinates", () => {
    expect(distanceMetres(51.5, -0.12, 51.5, -0.12)).toBe(0);
    expect(Math.round(distanceMetres(51.5, -0.12, 51.51, -0.12))).toBeGreaterThan(1100);
    const inside = evaluateLocation({ lat: 51.5003, lng: -0.12, accuracy: 10 }, [depot]);
    expect(inside).toEqual({ result: "inside", site: "Depot", distance_m: 50 });
    expect(Object.keys(inside)).not.toContain("lat");
  });
  it("a poor reading cannot widen the radius without limit", () => {
    const far = { lat: 51.51, lng: -0.12, accuracy: 50_000 };
    expect(evaluateLocation(far, [depot]).result).toBe("outside");
    expect(evaluateLocation({ lat: 51.5017, lng: -0.12, accuracy: 150 }, [depot]).result).toBe("inside");
  });
  it("handles refused, broken and site-less readings", () => {
    expect(evaluateLocation(null, [depot]).result).toBe("not_shared");
    expect(evaluateLocation({ lat: Number.NaN, lng: 0 }, [depot]).result).toBe("not_shared");
    expect(evaluateLocation({ lat: 400, lng: 0 }, [depot]).result).toBe("not_shared");
    expect(evaluateLocation({ lat: 1, lng: 1 }, [])).toEqual({ result: "outside", site: null, distance_m: null });
  });
  it("only `require` blocks, and a person who says no is not treated as outside", () => {
    const no = { result: "not_shared" as const, site: null, distance_m: null };
    const out = { result: "outside" as const, site: "Depot", distance_m: 900 };
    expect(locationGate("off", no)).toEqual({ allow: true });
    expect(locationGate("flag", out)).toEqual({ allow: true });
    expect(locationGate("require", no)).toEqual({ allow: false, code: "location_required" });
    expect(locationGate("require", out)).toEqual({ allow: false, code: "outside_site" });
  });
});

describe("hours", () => {
  it("takes unpaid breaks off, never below zero", () => {
    expect(netMinutes("2026-01-01T09:00:00Z", "2026-01-01T17:00:00Z", 30)).toBe(450);
    expect(netMinutes("2026-01-01T09:00:00Z", "2026-01-01T09:10:00Z", 60)).toBe(0);
  });
  it("checks the times a fix would produce", () => {
    const now = new Date("2026-01-02T12:00:00Z");
    const open = { clock_in: "2026-01-01T09:00:00.000Z", clock_out: null };
    expect(resolveFix(open, { clock_out: "2026-01-01T17:00:00Z" }, now)).toEqual({ ok: true, times: { clock_in: "2026-01-01T09:00:00.000Z", clock_out: "2026-01-01T17:00:00.000Z" } });
    expect(resolveFix(open, {}, now)).toEqual({ ok: false, problem: "nothing" });
    expect(resolveFix(null, { clock_in: "2026-01-01T09:00:00Z" }, now)).toEqual({ ok: false, problem: "out_required" });
    expect(resolveFix(null, { clock_out: "2026-01-01T09:00:00Z" }, now)).toEqual({ ok: false, problem: "in_required" });
    expect(resolveFix(open, { clock_out: "2026-01-01T08:00:00Z" }, now)).toEqual({ ok: false, problem: "order" });
    expect(resolveFix(open, { clock_out: "2026-01-02T10:00:00Z" }, now)).toEqual({ ok: false, problem: "too_long" });
    expect(resolveFix(null, { clock_in: "2026-01-02T10:00:00Z", clock_out: "2026-01-02T18:00:00Z" }, now)).toEqual({ ok: false, problem: "future" });
  });
  it("shows only a first name and initial", () => {
    expect(shortName("Ana Maria Lopez")).toBe("Ana L.");
    expect(shortName("Prince")).toBe("Prince");
  });
});

import { describe, expect, it } from "vitest";
import { instantToZonedWall, zonedWallToInstant } from "../zoned";

describe("zoned wall time", () => {
  it("turns wall time in a zone into the instant", () => {
    expect(zonedWallToInstant("2026-03-10", "09:30", "UTC")?.toISOString()).toBe("2026-03-10T09:30:00.000Z");
    expect(zonedWallToInstant("2026-01-15", "09:00", "America/New_York")?.toISOString()).toBe("2026-01-15T14:00:00.000Z");
    expect(zonedWallToInstant("2026-07-15", "09:00", "America/New_York")?.toISOString()).toBe("2026-07-15T13:00:00.000Z");
    expect(zonedWallToInstant("2026-07-15", "09:00", "Asia/Kolkata")?.toISOString()).toBe("2026-07-15T03:30:00.000Z");
  });

  it("settles across a daylight saving change", () => {
    // New York springs forward on 2026-03-08 at 02:00; 12:00 that day is already UTC-4.
    expect(zonedWallToInstant("2026-03-08", "12:00", "America/New_York")?.toISOString()).toBe("2026-03-08T16:00:00.000Z");
    expect(zonedWallToInstant("2026-03-07", "12:00", "America/New_York")?.toISOString()).toBe("2026-03-07T17:00:00.000Z");
  });

  it("round-trips through the zone", () => {
    const at = zonedWallToInstant("2026-11-02", "16:45", "Europe/Berlin");
    expect(at).not.toBeNull();
    expect(instantToZonedWall((at as Date).toISOString(), "Europe/Berlin")).toEqual({ date: "2026-11-02", time: "16:45" });
  });

  it("refuses malformed input and unknown zones", () => {
    expect(zonedWallToInstant("2026-3-1", "09:00", "UTC")).toBeNull();
    expect(zonedWallToInstant("2026-03-10", "9:00", "UTC")).toBeNull();
    expect(zonedWallToInstant("2026-03-10", "09:00", "Not/AZone")).toBeNull();
  });
});

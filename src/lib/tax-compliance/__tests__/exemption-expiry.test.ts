import { describe, expect, it } from "vitest";
import { ExemptionExpiry, exemptionCounts, shownExpiry, storedExpiry } from "../exemption-expiry";
import { ExemptionInputSchema } from "../store";

describe("exemption expiry", () => {
  it("accepts a real day or a moment with its zone, and nothing else", () => {
    for (const ok of ["2026-01-31", "2028-02-29", "2026-01-31T17:00:00Z", "2026-01-31T17:00:00-05:00"]) expect(ExemptionExpiry.safeParse(ok).success).toBe(true);
    for (const bad of ["soon", "tomorrow", "infinity", "2026-02-30", "2026-02-30T00:00:00Z", ""]) {
      const r = ExemptionInputSchema.safeParse({ contact_id: "c", jurisdiction: "CA", expires_at: bad });
      expect(r.error?.flatten().fieldErrors.expires_at).toEqual(["Pick a real date"]);
    }
    expect(ExemptionInputSchema.safeParse({ contact_id: "c", jurisdiction: "CA", expires_at: null }).success).toBe(true);
  });

  it("saves a moment in UTC and refuses one the database cannot hold", () => {
    expect(ExemptionExpiry.parse("2026-01-31T17:00:00+23:00")).toBe("2026-01-30T18:00:00.000Z");
    for (const bad of ["0000-06-01T00:00:00Z", "9999-12-31T23:59:59-05:00"]) expect(ExemptionExpiry.safeParse(bad).success).toBe(false);
  });

  it("shows the day that was chosen, for new rows and those saved before", () => {
    expect(shownExpiry(storedExpiry("2026-01-31"))).toBe("2026-01-31");
    expect(shownExpiry(new Date("2026-01-31T00:00:00.000Z"))).toBe("2026-01-31");
    expect(shownExpiry("2026-01-31 00:00:00+00")).toBe("2026-01-31");
    expect(shownExpiry("2026-01-31T17:00:00-05:00")).toBe("2026-01-31T22:00:00.000Z");
    expect(shownExpiry(storedExpiry("9999-12-31"))).toBe("9999-12-31");
    expect(shownExpiry(storedExpiry(null))).toBeNull();
  });

  it("counts through the last day in every US state, then stops", () => {
    const saved = storedExpiry("2026-01-31");
    expect(exemptionCounts(saved, new Date("2026-01-31T23:59:00-05:00"))).toBe(true); // New York
    expect(exemptionCounts(saved, new Date("2026-01-31T23:59:00-10:00"))).toBe(true); // Hawaii
    expect(exemptionCounts(saved, new Date("2026-02-01T09:00:00-05:00"))).toBe(false);
    expect(exemptionCounts(null, new Date("2126-01-01T00:00:00Z"))).toBe(true);
  });

  it("an exact moment counts until then", () => {
    expect(exemptionCounts("2026-01-31T17:00:00Z", new Date("2026-01-31T17:00:00Z"))).toBe(true);
    expect(exemptionCounts("2026-01-31T17:00:00Z", new Date("2026-01-31T17:00:01Z"))).toBe(false);
  });
});

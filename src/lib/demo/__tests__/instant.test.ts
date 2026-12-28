import { describe, expect, it } from "vitest";
import { demoInstant } from "../plan";

describe("sample booking times", () => {
  // 01:30 UTC on the 23rd is still the evening of the 22nd in New York.
  const evening = new Date("2026-12-23T01:30:00Z");

  it("uses the business's own day, not the UTC day", () => {
    expect(demoInstant(evening, 0, 11, "America/New_York").toISOString()).toBe("2026-12-22T16:00:00.000Z");
  });

  it("counts offsets across a month end", () => {
    expect(demoInstant(evening, 13, 16, "America/New_York").toISOString()).toBe("2027-01-04T21:00:00.000Z");
  });

  it("works ahead of UTC", () => {
    expect(demoInstant(evening, 0, 11, "Asia/Kolkata").toISOString()).toBe("2026-12-23T05:30:00.000Z");
  });
});
